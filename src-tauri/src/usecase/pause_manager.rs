use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use chrono::{DateTime, Local};
use serde::Serialize;
use tauri_plugin_global_shortcut::Shortcut;
use tokio::time::Instant;

use crate::domain::{dmm_shortcut::DmmLaunchScope, file::SteamLaunch};
use tokio::sync::watch;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum StoreLaunchScope {
    Dmm(DmmLaunchScope),
    Steam(SteamLaunch),
}

#[derive(Clone, Debug)]
pub(crate) struct PauseTransition {
    pub at: Instant,
    pub wall_time: DateTime<Local>,
    pub is_paused: bool,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ProcessKey {
    pub pid: u32,
    pub created_at: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TrackingOwner(i32, u64);

impl TrackingOwner {
    pub(crate) fn game_id(self) -> i32 {
        self.0
    }

    pub fn session_id(self) -> String {
        self.1.to_string()
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum PresenceOrigin {
    Ordinary,
    Store,
    #[default]
    Unresolved,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct PresenceClock {
    pub observed_at: Instant,
    pub elapsed: Duration,
    pub running: bool,
    pub start: i64,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct PresenceSelection {
    pub owner: TrackingOwner,
    pub phase: TrackingPhase,
    pub origin: PresenceOrigin,
    pub clock: Option<PresenceClock>,
    pub registration: u64,
    pub blocked: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TrackingSession {
    pub game_id: i32,
    pub process_id: u32,
    pub process: ProcessKey,
    pub owner: TrackingOwner,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TrackingPhase {
    Launching,
    Discovering,
    LaunchUncertain,
    Tracking,
    Finishing,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackingState {
    sessions: Vec<SessionSnapshot>,
    revision: u64,
    is_tracking: bool,
    is_paused: bool,
    active_game_id: Option<i32>,
    active_process_id: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionSnapshot {
    game_id: i32,
    session_id: String,
    process_id: Option<u32>,
    phase: TrackingPhase,
    is_paused: bool,
    can_cancel_dmm_wait: bool,
}

/// Keeps ownership and pause transitions stable for synchronous platform operations.
#[derive(Debug)]
pub struct TrackingOwnerGuard<'a> {
    _guard: MutexGuard<'a, ()>,
}

#[derive(Debug)]
pub struct PauseToggleGuard<'a> {
    owner: TrackingOwner,
    is_paused: bool,
    state: &'a Mutex<TrackingRegistry>,
    rolled_back: bool,
    _owner_guard: TrackingOwnerGuard<'a>,
}

impl PauseToggleGuard<'_> {
    pub fn is_paused(&self) -> bool {
        self.is_paused
    }

    pub fn rollback(mut self) {
        self.rolled_back = true;
    }
}

impl Drop for PauseToggleGuard<'_> {
    fn drop(&mut self) {
        if self.rolled_back {
            return;
        }
        let mut state = lock(self.state);
        let session = state.sessions.get_mut(&self.owner.0).unwrap();
        if session.paused != self.is_paused {
            session.paused = self.is_paused;
            if let Some(clock) = session.presence_clock.as_mut() {
                clock.running = false;
            }
            session.transitions.push_back(PauseTransition {
                at: Instant::now(),
                wall_time: Local::now(),
                is_paused: self.is_paused,
            });
            state.revision += 1;
            state.presence_changed();
        }
    }
}

#[derive(Debug)]
struct Session {
    owner: TrackingOwner,
    phase: TrackingPhase,
    process: Option<ProcessKey>,
    paused: bool,
    transitions: VecDeque<PauseTransition>,
    probe: Arc<tokio::sync::Notify>,
    retry_after: Option<Instant>,
    dmm_wait_until: Option<Instant>,
    store_launch_scope: Option<StoreLaunchScope>,
    confirming_retry: bool,
    changing_registration: bool,
    presence_origin: PresenceOrigin,
    presence_clock: Option<PresenceClock>,
}

impl Session {
    fn tracking(&self) -> Option<TrackingSession> {
        let process = self
            .process
            .filter(|_| self.phase == TrackingPhase::Tracking)?;
        Some(TrackingSession {
            game_id: self.owner.0,
            owner: self.owner,
            process_id: process.pid,
            process,
        })
    }
}

#[derive(Debug)]
struct PresenceChanges(watch::Sender<()>);

impl Default for PresenceChanges {
    fn default() -> Self {
        Self(watch::channel(()).0)
    }
}

#[derive(Debug, Default)]
struct TrackingRegistry {
    sessions: HashMap<i32, Session>,
    process_owners: HashMap<ProcessKey, TrackingOwner>,
    next_owner: u64,
    revision: u64,
    foreground: Option<ProcessKey>,
    shutting_down: bool,
    presence_changes: PresenceChanges,
    presence_owner: Option<TrackingOwner>,
    foreground_observed: bool,
    registration_serial: u64,
    registrations: HashMap<i32, (u64, bool)>,
    resolve_presence_origin: bool,
}

impl TrackingRegistry {
    fn foreground_owner(&self) -> Option<TrackingOwner> {
        self.foreground
            .and_then(|key| self.process_owners.get(&key).copied())
    }

    fn live_owner(&self, owner: TrackingOwner) -> Option<&Session> {
        self.sessions.get(&owner.0).filter(|session| {
            session.owner == owner && session.phase != TrackingPhase::Finishing
        })
    }

    fn presence_changed(&mut self) {
        if self.presence_owner.and_then(|owner| self.live_owner(owner)).is_none() {
            self.presence_owner = self.foreground_owner()
                .filter(|owner| self.live_owner(*owner).and_then(Session::tracking).is_some())
                .or_else(|| self.sessions.values()
                    .filter(|session| session.phase != TrackingPhase::Finishing)
                    .map(|session| session.owner)
                    .max_by_key(|owner| owner.1));
        }
        self.presence_changes.0.send_replace(());
    }

    fn registration(&self, game_id: i32) -> (u64, bool) {
        self.registrations.get(&game_id).copied().unwrap_or_default()
    }

    fn control(&self, fallback: bool) -> Option<TrackingSession> {
        let owner = self.foreground_owner();
        if let Some(target) = owner.and_then(|owner| {
            self.sessions
                .get(&owner.0)
                .filter(|session| session.owner == owner)
                .and_then(Session::tracking)
        }) {
            return Some(target);
        }
        if fallback {
            let mut tracking = self.sessions.values().filter_map(Session::tracking);
            let first = tracking.next()?;
            return tracking.next().is_none().then_some(first);
        }
        None
    }
}

#[derive(Default)]
pub(crate) struct ShortcutRegistration {
    pub active: Option<Shortcut>,
    pub pending_release: Option<Shortcut>,
}

impl ShortcutRegistration {
    pub fn retry_release<E>(
        &mut self,
        unregister: impl FnOnce(Shortcut) -> Result<(), E>,
    ) -> Result<(), E> {
        if let Some(key) = self.pending_release {
            unregister(key)?;
            self.pending_release = None;
        }
        Ok(())
    }
}

#[derive(Clone, Default)]
pub struct PauseManager {
    state: Arc<Mutex<TrackingRegistry>>,
    ownership_transition: Arc<Mutex<()>>,
    // Only the key actually registered for gameplay. Serialize settings writes,
    // game startup and final release without blocking play time updates on I/O.
    pause_shortcut: Arc<tokio::sync::Mutex<ShortcutRegistration>>,
}

impl PauseManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub(crate) fn presence_changes(&self) -> watch::Receiver<()> {
        lock(&self.state).presence_changes.0.subscribe()
    }

    pub(crate) fn set_resolve_presence_origin(&self, enabled: bool) {
        lock(&self.state).resolve_presence_origin = enabled;
    }

    pub(crate) fn resolve_presence_origin(&self) -> bool {
        lock(&self.state).resolve_presence_origin
    }

    // The worker also uses this boundary to linearize approval of a SET with settings changes.
    pub(crate) fn with_presence_context<T>(
        &self,
        previous_game: Option<i32>,
        f: impl FnOnce(Option<PresenceSelection>, Option<(u64, bool)>) -> T,
    ) -> T {
        let state = lock(&self.state);
        let selected = state.presence_owner.and_then(|owner| {
            let session = state.live_owner(owner)?;
            let (registration, blocked) = state.registration(owner.0);
            (!state.shutting_down).then_some(PresenceSelection {
                owner,
                phase: session.phase,
                origin: session.presence_origin,
                clock: session.presence_clock,
                registration,
                blocked,
            })
        });
        f(selected, previous_game.map(|id| state.registration(id)))
    }

    pub(crate) fn presence_registration(&self, game_id: i32) -> (u64, bool) {
        lock(&self.state).registration(game_id)
    }

    pub(crate) fn changing_presence_registration(&self, ids: &[i32]) -> PresenceRegistrationGuard {
        let mut state = lock(&self.state);
        for id in ids {
            state.registration_serial += 1;
            let serial = state.registration_serial;
            state.registrations.insert(*id, (serial, true));
        }
        state.presence_changed();
        PresenceRegistrationGuard { manager: self.clone(), ids: ids.to_vec() }
    }

    pub(crate) fn observe_presence(&self, owner: TrackingOwner, process: Option<ProcessKey>, mut clock: Option<PresenceClock>) {
        let mut state = lock(&self.state);
        let Some(session) = state.sessions.get_mut(&owner.0).filter(|session| {
            session.owner == owner && session.phase == TrackingPhase::Tracking && session.process == process
        }) else { return; };
        // A toggle can be committed after the tracker drained the transitions.
        if session.paused || !session.transitions.is_empty() {
            if let Some(value) = clock.as_mut() { value.running = false; }
        }
        session.presence_clock = clock;
        state.presence_changed();
    }

    pub(crate) fn set_presence_origin(&self, owner: TrackingOwner, origin: PresenceOrigin) {
        let mut state = lock(&self.state);
        if let Some(session) = state.sessions.get_mut(&owner.0).filter(|session| session.owner == owner) {
            session.presence_origin = origin;
            state.presence_changed();
        }
    }

    pub(crate) fn transition(&self) -> TrackingOwnerGuard<'_> {
        TrackingOwnerGuard {
            _guard: lock(&self.ownership_transition),
        }
    }

    pub fn has_session(&self, game_id: i32) -> bool {
        lock(&self.state).sessions.contains_key(&game_id)
    }

    pub(crate) async fn lock_pause_shortcut(
        &self,
    ) -> tokio::sync::MutexGuard<'_, ShortcutRegistration> {
        self.pause_shortcut.lock().await
    }

    pub(crate) fn matches_pause_shortcut(&self, shortcut: Shortcut) -> bool {
        // Do not queue input during a rebind: foreground ownership may change.
        self.pause_shortcut
            .try_lock()
            .is_ok_and(|binding| binding.active == Some(shortcut))
    }

    pub(crate) fn has_tracking_session(&self) -> bool {
        lock(&self.state)
            .sessions
            .values()
            .any(|session| session.tracking().is_some())
    }

    pub fn has_reservations(&self) -> bool {
        !lock(&self.state).sessions.is_empty()
    }

    pub fn is_paused(&self) -> bool {
        self.snapshot().is_paused
    }

    pub fn is_shutting_down(&self) -> bool {
        lock(&self.state).shutting_down
    }

    pub fn begin_shutdown(&self) -> bool {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        if state.shutting_down {
            return false;
        }
        state.shutting_down = true;
        state.presence_changed();
        true
    }

    pub fn cancel_shutdown(&self) {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        state.shutting_down = false;
        state.presence_changed();
    }

    pub fn shutdown_ready(&self) -> bool {
        lock(&self.state)
            .sessions
            .values()
            .all(|session| session.phase == TrackingPhase::LaunchUncertain)
    }

    pub fn begin_tracking(&self, game_id: i32) -> Option<(TrackingOwner, TrackingOwnerGuard<'_>)> {
        let guard = self.transition();
        let mut state = lock(&self.state);
        if state.shutting_down || state.sessions.contains_key(&game_id) {
            return None;
        }
        state.next_owner += 1;
        let owner = TrackingOwner(game_id, state.next_owner);
        state.sessions.insert(
            game_id,
            Session {
                owner,
                phase: TrackingPhase::Launching,
                process: None,
                paused: false,
                transitions: VecDeque::new(),
                probe: Arc::new(tokio::sync::Notify::new()),
                retry_after: None,
                dmm_wait_until: None,
                store_launch_scope: None,
                confirming_retry: false,
                changing_registration: false,
                presence_origin: PresenceOrigin::Unresolved,
                presence_clock: None,
            },
        );
        state.revision += 1;
        state.presence_owner = Some(owner);
        state.presence_changed();
        Some((owner, guard))
    }

    pub(crate) fn probe_signal(&self, owner: TrackingOwner) -> Option<Arc<tokio::sync::Notify>> {
        let state = lock(&self.state);
        let entry = state
            .sessions
            .get(&owner.0)
            .filter(|session| session.owner == owner)?;
        Some(entry.probe.clone())
    }

    pub(crate) fn store_launch_scope(&self, owner: TrackingOwner) -> Option<StoreLaunchScope> {
        lock(&self.state)
            .sessions
            .get(&owner.0)
            .filter(|session| session.owner == owner)?
            .store_launch_scope
            .clone()
    }

    pub(crate) fn remember_store_launch_scope(
        &self,
        owner: TrackingOwner,
        scope: StoreLaunchScope,
    ) -> bool {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        if state.shutting_down {
            return false;
        }
        let Some(session) = state.sessions.get_mut(&owner.0).filter(|session| {
            session.owner == owner && session.phase == TrackingPhase::Launching
        }) else {
            return false;
        };
        let recorded = session.store_launch_scope.get_or_insert_with(|| scope.clone());
        *recorded == scope
    }

    pub fn request_uncertain_probe(&self, game_id: i32) {
        if let Some(session) = lock(&self.state).sessions.get(&game_id) {
            if session.phase == TrackingPhase::LaunchUncertain {
                session.probe.notify_one();
            }
        }
    }

    pub(crate) fn start_discovery(&self, owner: TrackingOwner, dmm_wait_until: Option<Instant>) {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        let Some(session) = state.sessions.get_mut(&owner.0).filter(|session| {
            session.owner == owner && session.phase == TrackingPhase::Launching
        }) else { return };
        session.phase = TrackingPhase::Discovering;
        session.dmm_wait_until = dmm_wait_until;
        state.revision += 1;
        state.presence_changed();
    }

    // A manual cancellation cannot withdraw a request already delivered to
    // DMM. Unlock Play, but keep observing it and recheck before any retry.
    pub(crate) fn cancel_dmm_wait(&self, game_id: i32, session_id: &str) -> bool {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        let Some(session) = state.sessions.get_mut(&game_id).filter(|session| {
            session.owner.session_id() == session_id && session.phase == TrackingPhase::Discovering
                && session.process.is_none() && session.dmm_wait_until.is_some()
        }) else { return false };
        session.phase = TrackingPhase::LaunchUncertain;
        session.retry_after = session.dmm_wait_until;
        session.probe.notify_one();
        state.revision += 1;
        state.presence_changed();
        true
    }

    pub(crate) fn release_rejected_dmm(&self, owner: TrackingOwner) -> bool {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        if !state.sessions.get(&owner.0).is_some_and(|session| {
            session.owner == owner && session.dmm_wait_until.is_some() && session.process.is_none()
                && !session.changing_registration && !session.confirming_retry
                && matches!(session.phase, TrackingPhase::Discovering | TrackingPhase::LaunchUncertain)
        }) {
            return false;
        }
        state.sessions.remove(&owner.0);
        state.revision += 1;
        state.presence_changed();
        true
    }

    pub(crate) fn mark_uncertain(&self, owner: TrackingOwner, retry_after: Instant) {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        let Some(session) = state.sessions.get_mut(&owner.0).filter(|session| {
            session.owner == owner
                && matches!(
                    session.phase,
                    TrackingPhase::Launching
                        | TrackingPhase::Discovering
                        | TrackingPhase::LaunchUncertain
                )
        }) else {
            return;
        };
        let changed = session.phase != TrackingPhase::LaunchUncertain
            || session.retry_after != Some(retry_after);
        session.phase = TrackingPhase::LaunchUncertain;
        session.retry_after = Some(retry_after);
        if changed {
            state.revision += 1;
            state.presence_changed();
        }
    }

    pub(crate) fn uncertain_owner(&self, game_id: i32) -> Option<TrackingOwner> {
        let state = lock(&self.state);
        let session = state.sessions.get(&game_id)?;
        (session.phase == TrackingPhase::LaunchUncertain
            && !session.changing_registration
            && session.retry_after.is_some())
        .then_some(session.owner)
    }

    pub(crate) fn can_discover(&self, owner: TrackingOwner) -> bool {
        let state = lock(&self.state);
        state.sessions.get(&owner.0).is_some_and(|session| {
            session.owner == owner
                && matches!(
                    session.phase,
                    TrackingPhase::Discovering | TrackingPhase::LaunchUncertain
                )
        })
    }

    pub(crate) fn release_unissued_discovery(&self, owner: TrackingOwner) -> bool {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        if !state.sessions.get(&owner.0).is_some_and(|session| {
            session.owner == owner
                && session.phase == TrackingPhase::Discovering
                && session.process.is_none()
        }) {
            return false;
        }
        state.sessions.remove(&owner.0);
        state.revision += 1;
        state.presence_changed();
        true
    }

    pub(crate) fn uncertainty_expired(&self, owner: TrackingOwner) -> bool {
        let state = lock(&self.state);
        state.sessions.get(&owner.0).is_some_and(|session| {
            session.owner == owner
                && session.phase == TrackingPhase::LaunchUncertain
                && session
                    .retry_after
                    .is_some_and(|after| Instant::now() >= after)
        })
    }

    pub(crate) fn begin_retry_confirmation(
        &self,
        owner: TrackingOwner,
    ) -> Option<RetryConfirmation<'_>> {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        let session = state.sessions.get_mut(&owner.0).filter(|session| {
            session.owner == owner
                && session.phase == TrackingPhase::LaunchUncertain
                && !session.confirming_retry
                && !session.changing_registration
                // For a verified DMM target, Play rechecks
                // the original game before and after consent. Keep the full deadline
                // for recovery of a missing registration and for all other launches.
                && session
                    .retry_after
                    .is_some_and(|after| matches!(session.store_launch_scope, Some(StoreLaunchScope::Dmm(_))) || Instant::now() >= after)
        })?;
        session.confirming_retry = true;
        Some(RetryConfirmation {
            manager: self,
            owner,
        })
    }

    pub(crate) fn reserve_retry(
        &self,
        confirmation: &RetryConfirmation<'_>,
    ) -> Option<TrackingOwner> {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        let owner = confirmation.owner;
        if state.shutting_down {
            return None;
        }
        state.sessions.get(&owner.0).filter(|session| {
            session.owner == owner
                && session.phase == TrackingPhase::LaunchUncertain
                && session.confirming_retry
                && !session.changing_registration
        })?;
        state.next_owner += 1;
        let next = TrackingOwner(owner.0, state.next_owner);
        let session = state.sessions.get_mut(&owner.0)?;
        session.owner = next;
        session.phase = TrackingPhase::Launching;
        session.dmm_wait_until = None;
        // Retain the old deadline while preparing the retry. A failed handoff
        // must not stop discovery of a game launched by the original request.
        session.confirming_retry = false;
        session.probe = Arc::new(tokio::sync::Notify::new());
        session.presence_origin = PresenceOrigin::Unresolved;
        session.presence_clock = None;
        state.revision += 1;
        state.presence_owner = Some(next);
        state.presence_changed();
        Some(next)
    }

    pub(crate) fn pending_dmm_discovery(
        &self,
        owner: TrackingOwner,
    ) -> Option<(std::path::PathBuf, Instant)> {
        let state = lock(&self.state);
        let session = state.sessions.get(&owner.0)?;
        let until = session.retry_after?;
        if session.owner != owner
            || session.phase != TrackingPhase::Launching
            || Instant::now() >= until
        {
            return None;
        }
        let StoreLaunchScope::Dmm(scope) = session.store_launch_scope.as_ref()? else { return None };
        Some((scope.executable.clone(), until))
    }

    pub(crate) fn begin_uncertain_registration(
        &self,
        owner: TrackingOwner,
    ) -> Option<UncertainRegistration<'_>> {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        let session = state.sessions.get_mut(&owner.0).filter(|session| {
            session.owner == owner
                && session.phase == TrackingPhase::LaunchUncertain
                && !session.confirming_retry
                && !session.changing_registration
        })?;
        session.changing_registration = true;
        Some(UncertainRegistration {
            manager: self,
            owner,
        })
    }

    pub fn set_phase(&self, owner: TrackingOwner, phase: TrackingPhase) {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        let Some(session) = state
            .sessions
            .get_mut(&owner.0)
            .filter(|session| session.owner == owner)
        else {
            return;
        };
        if session.phase != phase {
            session.phase = phase;
            state.revision += 1;
            state.presence_changed();
        }
    }

    pub fn set_process_if_owner(&self, owner: TrackingOwner, process: ProcessKey) -> bool {
        self.update_process(owner, process, false)
    }

    pub(crate) fn claim_process(&self, owner: TrackingOwner, process: ProcessKey) -> bool {
        self.update_process(owner, process, true)
    }

    fn update_process(&self, owner: TrackingOwner, process: ProcessKey, initial: bool) -> bool {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        if state
            .process_owners
            .get(&process)
            .is_some_and(|existing| *existing != owner)
        {
            return false;
        }
        let Some(session) = state.sessions.get_mut(&owner.0).filter(|session| {
            session.owner == owner
                && session.phase != TrackingPhase::Finishing
                && !session.changing_registration
                && (!initial || session.phase != TrackingPhase::Tracking)
        }) else {
            return false;
        };
        if session.process == Some(process) && session.phase == TrackingPhase::Tracking {
            return true;
        }
        let old = session.process.replace(process);
        session.phase = TrackingPhase::Tracking;
        if initial || old.is_none() {
            session.presence_clock = None;
        }
        if let Some(old) = old {
            state.process_owners.remove(&old);
        }
        state.process_owners.insert(process, owner);
        state.revision += 1;
        state.presence_changed();
        true
    }

    pub fn tracking_game_guard(
        &self,
        game_id: i32,
        expected_process_id: Option<u32>,
    ) -> Option<(TrackingSession, TrackingOwnerGuard<'_>)> {
        let guard = self.transition();
        let session = lock(&self.state).sessions.get(&game_id)?.tracking()?;
        if expected_process_id.is_some_and(|pid| session.process_id != pid) {
            return None;
        }
        Some((session, guard))
    }

    pub(crate) fn take_pause_transitions(
        &self,
        owner: TrackingOwner,
    ) -> Option<(Vec<PauseTransition>, Instant, DateTime<Local>)> {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        let session = state
            .sessions
            .get_mut(&owner.0)
            .filter(|session| session.owner == owner)?;
        Some((
            session.transitions.drain(..).collect(),
            Instant::now(),
            Local::now(),
        ))
    }

    pub fn current_owner_guard(&self, owner: TrackingOwner) -> Option<TrackingOwnerGuard<'_>> {
        let guard = self.transition();
        lock(&self.state)
            .sessions
            .get(&owner.0)
            .filter(|session| session.owner == owner)?;
        Some(guard)
    }

    pub fn finish_tracking_if_owner(&self, owner: TrackingOwner) -> Option<TrackingOwnerGuard<'_>> {
        let guard = self.transition();
        let mut state = lock(&self.state);
        let session = state
            .sessions
            .get(&owner.0)
            .filter(|session| session.owner == owner)?;
        if let Some(process) = session.process {
            state.process_owners.remove(&process);
        }
        state.sessions.remove(&owner.0);
        state.revision += 1;
        state.presence_changed();
        Some(guard)
    }

    pub(crate) fn update_control_target(
        &self,
        _guard: &TrackingOwnerGuard<'_>,
        foreground: Option<ProcessKey>,
    ) -> bool {
        let mut state = lock(&self.state);
        let previous = state.control(true);
        let previous_foreground_owner = state.foreground_owner();
        let raw_changed = state.foreground != foreground;
        state.foreground = foreground;
        if state.foreground_observed && raw_changed {
            if let Some(owner) = state.foreground_owner().filter(|owner| {
                Some(*owner) != previous_foreground_owner
                    && state.live_owner(*owner).and_then(Session::tracking).is_some()
            }) {
                state.presence_owner = Some(owner);
            }
        }
        state.foreground_observed = true;
        if raw_changed {
            state.presence_changed();
        }
        let changed = state.control(true) != previous;
        if changed {
            state.revision += 1;
        }
        changed
    }

    pub(crate) fn has_paused_game_except(&self, except: Option<TrackingOwner>) -> bool {
        lock(&self.state).sessions.values().any(|session| {
            session.paused && Some(session.owner) != except && session.tracking().is_some()
        })
    }

    pub(crate) fn has_single_tracking_session(&self) -> bool {
        lock(&self.state)
            .sessions
            .values()
            .filter_map(Session::tracking)
            .take(2)
            .count()
            == 1
    }

    pub fn tracking_session(&self) -> Option<TrackingSession> {
        lock(&self.state).control(true)
    }

    pub(crate) fn screenshot_sessions(&self) -> Vec<TrackingSession> {
        lock(&self.state)
            .sessions
            .values()
            .filter_map(Session::tracking)
            .collect()
    }

    pub fn session_for_process(&self, process: ProcessKey) -> Option<TrackingSession> {
        let state = lock(&self.state);
        let owner = state.process_owners.get(&process)?;
        state.sessions.get(&owner.0)?.tracking()
    }

    pub fn snapshot(&self) -> TrackingState {
        let state = lock(&self.state);
        let active = state.control(true);
        let mut sessions: Vec<_> = state
            .sessions
            .values()
            .map(|session| SessionSnapshot {
                game_id: session.owner.0,
                session_id: session.owner.session_id(),
                process_id: session.process.map(|process| process.pid),
                phase: session.phase,
                is_paused: session.paused,
                can_cancel_dmm_wait: session.phase == TrackingPhase::Discovering && session.dmm_wait_until.is_some(),
            })
            .collect();
        sessions.sort_unstable_by_key(|session| session.game_id);
        TrackingState {
            revision: state.revision,
            is_tracking: sessions.iter().any(|session| {
                matches!(
                    session.phase,
                    TrackingPhase::Launching | TrackingPhase::Discovering | TrackingPhase::Tracking
                )
            }),
            is_paused: active.is_some_and(|session| state.sessions[&session.game_id].paused),
            active_game_id: active.map(|session| session.game_id),
            active_process_id: active.map(|session| session.process_id),
            sessions,
        }
    }

    pub fn toggle_for(
        &self,
        target: TrackingSession,
        resume: bool,
    ) -> Result<PauseToggleGuard<'_>, String> {
        let guard = self.transition();
        let state = lock(&self.state);
        let session = state
            .sessions
            .get(&target.game_id)
            .filter(|session| session.tracking() == Some(target))
            .ok_or_else(|| "対象ゲームの追跡セッションが変更されました".to_string())?;
        Ok(PauseToggleGuard {
            owner: session.owner,
            is_paused: !resume && !session.paused,
            state: &self.state,
            rolled_back: false,
            _owner_guard: guard,
        })
    }
}

pub(crate) struct PresenceRegistrationGuard {
    manager: PauseManager,
    ids: Vec<i32>,
}

impl Drop for PresenceRegistrationGuard {
    fn drop(&mut self) {
        let mut state = lock(&self.manager.state);
        for id in &self.ids {
            if let Some((_, blocked)) = state.registrations.get_mut(id) {
                *blocked = false;
            }
        }
        state.presence_changed();
    }
}

pub(crate) struct RetryConfirmation<'a> {
    manager: &'a PauseManager,
    owner: TrackingOwner,
}

impl Drop for RetryConfirmation<'_> {
    fn drop(&mut self) {
        let _guard = self.manager.transition();
        let mut state = lock(&self.manager.state);
        if let Some(session) = state
            .sessions
            .get_mut(&self.owner.0)
            .filter(|session| session.owner == self.owner)
        {
            session.confirming_retry = false;
        }
    }
}

pub(crate) struct UncertainRegistration<'a> {
    manager: &'a PauseManager,
    owner: TrackingOwner,
}

impl UncertainRegistration<'_> {
    pub(crate) fn commit(self) {
        self.manager.finish_tracking_if_owner(self.owner);
    }
}

impl Drop for UncertainRegistration<'_> {
    fn drop(&mut self) {
        let _guard = self.manager.transition();
        let mut state = lock(&self.manager.state);
        if let Some(session) = state
            .sessions
            .get_mut(&self.owner.0)
            .filter(|session| session.owner == self.owner)
        {
            session.changing_registration = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;

    fn key(pid: u32, created_at: u64) -> ProcessKey {
        ProcessKey { pid, created_at }
    }

    #[test]
    fn only_one_concurrent_request_can_reserve_a_game() {
        let manager = PauseManager::new();
        let barrier = Barrier::new(3);
        std::thread::scope(|scope| {
            let reserve = || {
                barrier.wait();
                manager.begin_tracking(1).is_some()
            };
            let first = scope.spawn(reserve);
            let second = scope.spawn(reserve);
            barrier.wait();
            assert_ne!(first.join().unwrap(), second.join().unwrap());
        });
    }

    #[tokio::test]
    async fn pause_key_is_shared_until_the_last_tracking_game_finishes() {
        let manager = PauseManager::new();
        let first = manager.begin_tracking(1).unwrap().0;
        let second = manager.begin_tracking(2).unwrap().0;
        assert!(!manager.has_tracking_session());
        assert!(manager.set_process_if_owner(first, key(10, 1)));
        assert!(manager.set_process_if_owner(second, key(20, 1)));
        let mut changing = manager.lock_pause_shortcut().await;
        manager.set_phase(first, TrackingPhase::Finishing);
        assert!(manager.has_tracking_session());
        assert!(manager.pause_shortcut.try_lock().is_err());
        let shortcut = "F4".parse().unwrap();
        changing.active = Some(shortcut);
        assert!(!manager.matches_pause_shortcut(shortcut));
        drop(changing);
        assert!(manager.clone().matches_pause_shortcut(shortcut));
        manager.set_phase(second, TrackingPhase::Finishing);
        assert!(!manager.has_tracking_session());
    }

    #[test]
    fn paused_indicator_survives_app_switches_until_the_last_paused_session_ends() {
        let manager = PauseManager::new();
        let a = manager.begin_tracking(1).unwrap().0;
        let b = manager.begin_tracking(2).unwrap().0;
        assert!(manager.set_process_if_owner(a, key(10, 1)));
        assert!(manager.set_process_if_owner(b, key(20, 1)));
        let first = manager.session_for_process(key(10, 1)).unwrap();
        let second = manager.session_for_process(key(20, 1)).unwrap();
        drop(manager.toggle_for(first, false).unwrap());
        manager.update_control_target(&manager.transition(), Some(key(90, 1)));
        assert!(manager.has_paused_game_except(None));
        assert!(!manager.has_paused_game_except(Some(a)));
        drop(manager.toggle_for(second, false).unwrap());
        assert!(manager.has_paused_game_except(Some(a)));
        drop(manager.toggle_for(first, true).unwrap());
        drop(manager.toggle_for(first, true).unwrap());
        assert_eq!(manager.take_pause_transitions(a).unwrap().0.len(), 2);
        assert!(manager.has_paused_game_except(None));
        manager.set_phase(b, TrackingPhase::Finishing);
        assert!(!manager.has_paused_game_except(None));
        assert!(manager.toggle_for(second, true).is_err());
    }

    #[test]
    fn sessions_pause_independently_and_cleanup_cannot_remove_new_owner() {
        let manager = PauseManager::new();
        let a = manager.begin_tracking(1).unwrap().0;
        let b = manager.begin_tracking(2).unwrap().0;
        assert!(manager.set_process_if_owner(a, key(10, 1)));
        assert!(!manager.set_process_if_owner(b, key(10, 1)));
        assert!(manager.set_process_if_owner(b, key(20, 1)));
        assert!(manager.tracking_session().is_none());
        manager.update_control_target(&manager.transition(), Some(key(10, 1)));
        let target = manager.tracking_session().unwrap();
        manager.toggle_for(target, false).unwrap().rollback();
        assert!(manager.take_pause_transitions(a).unwrap().0.is_empty());
        drop(manager.toggle_for(target, false).unwrap());
        assert_eq!(manager.take_pause_transitions(a).unwrap().0.len(), 1);
        assert!(manager.take_pause_transitions(b).unwrap().0.is_empty());
        assert!(manager.is_paused());
        let revision = manager.snapshot().revision;
        manager.update_control_target(&manager.transition(), Some(key(20, 1)));
        assert!(manager.snapshot().revision > revision);
        assert!(!manager.is_paused());

        drop(manager.finish_tracking_if_owner(a).unwrap());
        let next_a = manager.begin_tracking(1).unwrap().0;
        assert!(manager.set_process_if_owner(next_a, key(10, 2)));
        assert!(manager.finish_tracking_if_owner(a).is_none());
        assert!(manager.tracking_game_guard(1, Some(10)).is_some());
        assert!(manager.tracking_game_guard(2, Some(20)).is_some());
    }
}

#[cfg(test)]
mod uncertain_launch_tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn manual_dmm_cancel_unlocks_only_the_matching_wait_and_accepts_a_late_body() {
        let manager = PauseManager::new();
        let owner = manager.begin_tracking(42).unwrap().0;
        let other = manager.begin_tracking(43).unwrap().0;
        let deadline = Instant::now() + Duration::from_secs(780);
        assert!(manager.remember_store_launch_scope(owner, StoreLaunchScope::Dmm(DmmLaunchScope {
            registered_executable: "C:/Desktop/Game.url".into(),
            install_dir: "C:/Games/Example".into(),
            executable: "C:/Games/Example/Game.exe".into(),
            product_id: "synthetic".into(),
            game_type: "AMAIN".into(),
        })));
        manager.start_discovery(owner, Some(deadline));
        manager.start_discovery(other, None);
        assert!(manager.snapshot().sessions[0].can_cancel_dmm_wait);
        assert!(!manager.cancel_dmm_wait(43, &other.session_id()));
        assert!(!manager.cancel_dmm_wait(42, &other.session_id()));
        assert!(manager.cancel_dmm_wait(42, &owner.session_id()));
        assert!(!manager.snapshot().sessions[0].can_cancel_dmm_wait);
        assert!(!manager.cancel_dmm_wait(42, &owner.session_id()));
        assert!(manager.can_discover(owner));
        assert!(!manager.uncertainty_expired(owner));
        let consent = manager.begin_retry_confirmation(owner).unwrap();
        assert!(manager.claim_process(owner, ProcessKey { pid: 50, created_at: 100 }));
        assert!(manager.reserve_retry(&consent).is_none());
        assert!(!manager.cancel_dmm_wait(42, &owner.session_id()));
        assert!(!manager.release_rejected_dmm(owner));
        assert!(manager.tracking_game_guard(42, Some(50)).is_some());
    }

    #[test]
    fn rejected_dmm_launch_releases_only_its_own_reservation() {
        let manager = PauseManager::new();
        let owner = manager.begin_tracking(42).unwrap().0;
        let deadline = Instant::now() + Duration::from_secs(780);
        manager.start_discovery(owner, Some(deadline));
        assert!(manager.release_rejected_dmm(owner));
        assert!(!manager.claim_process(owner, ProcessKey { pid: 11, created_at: 100 }));
        assert!(manager.snapshot().sessions.is_empty());
        let next = manager.begin_tracking(42).unwrap().0;
        manager.start_discovery(next, Some(deadline));
        assert!(!manager.cancel_dmm_wait(42, &owner.session_id()));
        assert!(!manager.release_rejected_dmm(owner));
        assert!(manager.can_discover(next));
    }

    #[test]
    fn verified_dmm_retry_keeps_searching_and_a_late_game_wins_over_consent() {
        let registry = PauseManager::new();
        let owner = registry.begin_tracking(42).unwrap().0;
        let scope = DmmLaunchScope {
            registered_executable: "C:/Games/Example/Game.exe".into(),
            install_dir: "C:/Games/Example".into(),
            executable: "C:/Games/Example/Game.exe".into(),
            product_id: "synthetic".into(),
            game_type: "GMAIN".into(),
        };
        assert!(registry.remember_store_launch_scope(owner, StoreLaunchScope::Dmm(scope.clone())));
        registry.set_phase(owner, TrackingPhase::Discovering);
        assert!(registry.begin_retry_confirmation(owner).is_none());
        registry.mark_uncertain(owner, Instant::now() + Duration::from_secs(750));
        assert!(!registry.uncertainty_expired(owner));
        let consent = registry.begin_retry_confirmation(owner).unwrap();
        assert!(registry.begin_retry_confirmation(owner).is_none());
        assert!(registry.can_discover(owner));
        let game = ProcessKey {
            pid: 20,
            created_at: 200,
        };
        assert!(registry.claim_process(owner, game));
        assert!(registry.reserve_retry(&consent).is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn steam_copy_keeps_both_paths_and_app_id_without_enabling_early_dmm_retry() {
        let registry = PauseManager::new();
        let owner = registry.begin_tracking(42).unwrap().0;
        let mut launch = SteamLaunch {
            registered_executable: "D:/Library/Game.exe".into(),
            executable: "C:/Steam/steamapps/common/Title/Game.exe".into(),
            app_id: 77,
            client: "C:/Steam".into(),
        };
        let scope = StoreLaunchScope::Steam(launch.clone());
        assert!(registry.remember_store_launch_scope(owner, scope.clone()));
        registry.mark_uncertain(owner, Instant::now() + Duration::from_secs(60));
        assert!(registry.begin_retry_confirmation(owner).is_none());
        tokio::time::advance(Duration::from_secs(60)).await;
        let consent = registry.begin_retry_confirmation(owner).unwrap();
        let retry = registry.reserve_retry(&consent).unwrap();
        assert_eq!(registry.store_launch_scope(retry), Some(scope));
        assert!(registry.pending_dmm_discovery(retry).is_none());
        launch.app_id = 78;
        assert!(!registry.remember_store_launch_scope(retry, StoreLaunchScope::Steam(launch)));
    }

    #[tokio::test(start_paused = true)]
    async fn dmm_scope_stays_with_the_uncertain_request_across_retry() {
        let registry = PauseManager::new();
        let original = registry.begin_tracking(42).unwrap().0;
        let scope = DmmLaunchScope {
            registered_executable: "C:/Library/Example/Game.exe".into(),
            install_dir: "C:/Games/Dmm/Example".into(),
            executable: "C:/Games/Dmm/Example/Game.exe".into(),
            product_id: "synthetic-game".into(),
            game_type: "GMAIN".into(),
        };
        assert!(registry.remember_store_launch_scope(original, StoreLaunchScope::Dmm(scope.clone())));
        assert!(registry.pending_dmm_discovery(original).is_none());
        let deadline = Instant::now() + Duration::from_secs(750);
        registry.mark_uncertain(original, deadline);
        let consent = registry.begin_retry_confirmation(original).unwrap();
        let replacement = registry.reserve_retry(&consent).unwrap();
        assert!(registry.pending_dmm_discovery(original).is_none());
        assert_eq!(
            registry.pending_dmm_discovery(replacement),
            Some((scope.executable.clone(), deadline))
        );
        tokio::time::advance(Duration::from_secs(750)).await;
        assert!(registry.pending_dmm_discovery(replacement).is_none());
        assert_eq!(registry.store_launch_scope(replacement), Some(StoreLaunchScope::Dmm(scope.clone())));
        assert!(registry.store_launch_scope(original).is_none());
        assert!(!registry.remember_store_launch_scope(original, StoreLaunchScope::Dmm(scope.clone())));
        let mut changed = scope.clone();
        changed.executable = changed.install_dir.join("Other.exe");
        assert!(!registry.remember_store_launch_scope(replacement, StoreLaunchScope::Dmm(changed.clone())));
        changed = scope.clone();
        changed.product_id = "other-game".into();
        assert!(!registry.remember_store_launch_scope(replacement, StoreLaunchScope::Dmm(changed.clone())));
        assert!(registry.remember_store_launch_scope(replacement, StoreLaunchScope::Dmm(scope.clone())));
    }

    #[tokio::test(start_paused = true)]
    async fn delayed_body_preempts_confirmation_and_expired_retry_replaces_owner() {
        let registry = PauseManager::new();
        let previous = registry.begin_tracking(42).unwrap().0;
        let probe = registry.probe_signal(previous).unwrap();
        registry.set_phase(previous, TrackingPhase::Discovering);
        let expires = Instant::now() + Duration::from_secs(780);
        registry.mark_uncertain(previous, expires);
        assert!(registry.begin_retry_confirmation(previous).is_none());
        registry.request_uncertain_probe(42);
        probe.notified().await;
        tokio::time::advance(Duration::from_secs(780)).await;
        let consent = registry.begin_retry_confirmation(previous).unwrap();
        assert!(registry.begin_retry_confirmation(previous).is_none());

        let process = ProcessKey {
            pid: 20,
            created_at: 200,
        };
        assert!(registry.claim_process(previous, process));
        assert!(!registry.claim_process(previous, process));
        assert!(registry.reserve_retry(&consent).is_none());
        drop(consent);
        drop(registry.finish_tracking_if_owner(previous));

        let uncertain = registry.begin_tracking(42).unwrap().0;
        registry.mark_uncertain(uncertain, Instant::now());
        let first_dialog = registry.begin_retry_confirmation(uncertain).unwrap();
        drop(first_dialog);
        let consent = registry.begin_retry_confirmation(uncertain).unwrap();
        let retried = registry.reserve_retry(&consent).unwrap();
        assert_ne!(retried, uncertain);
        assert!(!registry.claim_process(uncertain, process));
        assert!(registry.claim_process(retried, process));
    }

    #[test]
    fn manual_registration_change_is_pinned_to_owner_until_database_outcome() {
        let registry = PauseManager::new();
        let owner = registry.begin_tracking(42).unwrap().0;
        let active = registry.begin_tracking(43).unwrap().0;
        let process = ProcessKey {
            pid: 20,
            created_at: 200,
        };
        assert!(registry.claim_process(active, process));
        assert!(registry.begin_uncertain_registration(owner).is_none());
        registry.mark_uncertain(owner, Instant::now());
        let changing = registry.begin_uncertain_registration(owner).unwrap();
        assert!(registry.begin_retry_confirmation(owner).is_none());
        assert!(registry.begin_tracking(42).is_none());
        assert!(!registry.claim_process(
            owner,
            ProcessKey {
                pid: 50,
                created_at: 300
            }
        ));
        drop(changing); // Persistence failed, the old reservation stays intact.
        assert!(registry.has_session(42));
        registry
            .begin_uncertain_registration(owner)
            .unwrap()
            .commit();
        assert!(!registry.has_session(42));
        assert!(registry.tracking_game_guard(43, Some(20)).is_some());
    }

    #[test]
    fn shutdown_waits_for_every_active_or_finishing_session() {
        let registry = PauseManager::new();
        let a = registry.begin_tracking(100).unwrap().0;
        let b = registry.begin_tracking(200).unwrap().0;
        registry.set_phase(a, TrackingPhase::Finishing);
        registry.set_phase(b, TrackingPhase::Finishing);
        assert!(registry.begin_shutdown());
        assert!(!registry.shutdown_ready());
        assert!(registry.begin_tracking(300).is_none());
        drop(registry.finish_tracking_if_owner(a));
        assert!(!registry.shutdown_ready());
        drop(registry.finish_tracking_if_owner(b));
        assert!(registry.shutdown_ready());
    }
}

#[cfg(test)]
#[test]
fn initial_attach_failure_releases_only_unissued_reservation() {
    let registry = PauseManager::new();
    let already_tracking = registry.begin_tracking(3).unwrap().0;
    let process = ProcessKey {
        pid: 17,
        created_at: 12,
    };
    assert!(registry.claim_process(already_tracking, process));
    let first = registry.begin_tracking(7).unwrap().0;
    registry.set_phase(first, TrackingPhase::Discovering);
    assert!(!registry.claim_process(first, process));
    assert!(registry.release_unissued_discovery(first));
    assert!(registry.tracking_game_guard(3, Some(17)).is_some());
    let previous = registry.begin_tracking(7).unwrap().0;
    registry.mark_uncertain(previous, Instant::now());
    assert!(!registry.release_unissued_discovery(previous));
    let change = registry.begin_uncertain_registration(previous).unwrap();
    assert!(registry.can_discover(previous));
    drop(change);
    assert!(registry.can_discover(previous));
}
