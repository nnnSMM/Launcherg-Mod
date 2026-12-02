use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex, MutexGuard},
};

use chrono::{DateTime, Local};
use serde::Serialize;
use tokio::time::Instant;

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
    pub fn session_id(self) -> String {
        self.1.to_string()
    }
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
            session.transitions.push_back(PauseTransition {
                at: Instant::now(),
                wall_time: Local::now(),
                is_paused: self.is_paused,
            });
            state.revision += 1;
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

#[derive(Debug, Default)]
struct TrackingRegistry {
    sessions: HashMap<i32, Session>,
    process_owners: HashMap<ProcessKey, TrackingOwner>,
    next_owner: u64,
    revision: u64,
    foreground: Option<ProcessKey>,
    overlay_owner: Option<TrackingOwner>,
    shutting_down: bool,
    pause_shortcut: Option<tauri_plugin_global_shortcut::Shortcut>,
}

impl TrackingRegistry {
    fn control(&self, fallback: bool) -> Option<TrackingSession> {
        let owner = self.overlay_owner.or_else(|| {
            self.foreground
                .and_then(|key| self.process_owners.get(&key).copied())
        });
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

#[derive(Clone, Default)]
pub struct PauseManager {
    state: Arc<Mutex<TrackingRegistry>>,
    ownership_transition: Arc<Mutex<()>>,
}

impl PauseManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub(crate) fn transition(&self) -> TrackingOwnerGuard<'_> {
        TrackingOwnerGuard {
            _guard: lock(&self.ownership_transition),
        }
    }

    pub fn has_session(&self, game_id: i32) -> bool {
        lock(&self.state).sessions.contains_key(&game_id)
    }

    pub(super) fn register_pause_shortcut(
        &self,
        _guard: &TrackingOwnerGuard<'_>,
        owner: TrackingOwner,
        shortcut: tauri_plugin_global_shortcut::Shortcut,
        register: impl FnOnce() -> bool,
    ) {
        let absent = {
            let state = lock(&self.state);
            state.pause_shortcut.is_none()
                && state.sessions.get(&owner.0).is_some_and(|session| {
                    session.owner == owner && session.phase == TrackingPhase::Tracking
                })
        };
        if absent && register() {
            lock(&self.state).pause_shortcut = Some(shortcut);
        }
    }

    pub(super) fn take_unused_pause_shortcut(
        &self,
        _guard: &TrackingOwnerGuard<'_>,
    ) -> Option<tauri_plugin_global_shortcut::Shortcut> {
        let mut state = lock(&self.state);
        if state
            .sessions
            .values()
            .any(|session| session.tracking().is_some())
        {
            None
        } else {
            state.pause_shortcut.take()
        }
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
        true
    }

    pub fn cancel_shutdown(&self) {
        let _guard = self.transition();
        lock(&self.state).shutting_down = false;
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
            },
        );
        state.revision += 1;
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

    pub fn request_uncertain_probe(&self, game_id: i32) {
        if let Some(session) = lock(&self.state).sessions.get(&game_id) {
            if session.phase == TrackingPhase::LaunchUncertain {
                session.probe.notify_one();
            }
        }
    }

    pub(crate) fn mark_discovery_failed(&self, owner: TrackingOwner) {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        if let Some(session) = state
            .sessions
            .get_mut(&owner.0)
            .filter(|session| session.owner == owner && session.phase == TrackingPhase::Discovering)
        {
            session.phase = TrackingPhase::LaunchUncertain;
            state.revision += 1;
        }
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
        }
    }

    pub fn set_process_if_owner(&self, owner: TrackingOwner, process: ProcessKey) -> bool {
        let _guard = self.transition();
        let mut state = lock(&self.state);
        if state
            .process_owners
            .get(&process)
            .is_some_and(|existing| *existing != owner)
        {
            return false;
        }
        let Some(session) = state
            .sessions
            .get_mut(&owner.0)
            .filter(|session| session.owner == owner && session.phase != TrackingPhase::Finishing)
        else {
            return false;
        };
        if session.process == Some(process) && session.phase == TrackingPhase::Tracking {
            return true;
        }
        let old = session.process.replace(process);
        session.phase = TrackingPhase::Tracking;
        if let Some(old) = old {
            state.process_owners.remove(&old);
        }
        state.process_owners.insert(process, owner);
        state.revision += 1;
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
        if state.overlay_owner == Some(owner) {
            state.overlay_owner = None;
        }
        state.revision += 1;
        Some(guard)
    }

    pub(crate) fn update_control_target(
        &self,
        _guard: &TrackingOwnerGuard<'_>,
        foreground: Option<ProcessKey>,
        overlay_owner: Option<TrackingOwner>,
    ) -> bool {
        let mut state = lock(&self.state);
        let previous = state.control(true);
        state.foreground = foreground;
        state.overlay_owner = overlay_owner;
        let changed = state.control(true) != previous;
        if changed {
            state.revision += 1;
        }
        changed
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

    #[test]
    fn sessions_pause_independently_and_cleanup_cannot_remove_new_owner() {
        let manager = PauseManager::new();
        let a = manager.begin_tracking(1).unwrap().0;
        let b = manager.begin_tracking(2).unwrap().0;
        assert!(manager.set_process_if_owner(a, key(10, 1)));
        assert!(!manager.set_process_if_owner(b, key(10, 1)));
        assert!(manager.set_process_if_owner(b, key(20, 1)));
        assert!(manager.tracking_session().is_none());
        manager.update_control_target(&manager.transition(), Some(key(10, 1)), None);
        let target = manager.tracking_session().unwrap();
        manager.toggle_for(target, false).unwrap().rollback();
        assert!(manager.take_pause_transitions(a).unwrap().0.is_empty());
        drop(manager.toggle_for(target, false).unwrap());
        assert_eq!(manager.take_pause_transitions(a).unwrap().0.len(), 1);
        assert!(manager.take_pause_transitions(b).unwrap().0.is_empty());
        assert!(manager.is_paused());
        let revision = manager.snapshot().revision;
        manager.update_control_target(&manager.transition(), Some(key(20, 1)), None);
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
