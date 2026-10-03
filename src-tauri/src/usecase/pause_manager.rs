use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, MutexGuard},
};

use chrono::{DateTime, Local};
use tokio::time::Instant;

#[derive(Clone, Debug)]
pub(crate) struct PauseTransition {
    pub at: Instant,
    pub wall_time: DateTime<Local>,
    pub is_paused: bool,
}

fn lock_state(lock: &Mutex<PauseState>) -> MutexGuard<'_, PauseState> {
    lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn lock_transition(lock: &Mutex<()>) -> MutexGuard<'_, ()> {
    lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrackingSession {
    pub game_id: i32,
    pub process_id: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TrackingOwner(u64);

/// Keeps tracking ownership stable while synchronous shared-resource cleanup runs.
///
/// The pause-state mutex is not held by this guard, so state reads remain safe. Ownership
/// transitions (`begin_tracking`/`finish_tracking_if_owner`) must not be called until it drops.
#[derive(Debug)]
pub struct TrackingOwnerGuard<'a> {
    _guard: MutexGuard<'a, ()>,
}

#[derive(Debug)]
pub struct PauseToggleGuard<'a> {
    previous_is_paused: bool,
    is_paused: bool,
    state: &'a Mutex<PauseState>,
    at: Instant,
    wall_time: DateTime<Local>,
    rolled_back: bool,
    _owner_guard: TrackingOwnerGuard<'a>,
}

impl PauseToggleGuard<'_> {
    pub fn is_paused(&self) -> bool {
        self.is_paused
    }

    /// Restore the state from before this toggle while the ownership transition is still locked.
    pub fn rollback(mut self) {
        lock_state(self.state).is_paused = self.previous_is_paused;
        self.rolled_back = true;
    }
}

impl Drop for PauseToggleGuard<'_> {
    fn drop(&mut self) {
        if !self.rolled_back && self.previous_is_paused != self.is_paused {
            lock_state(self.state)
                .pause_transitions
                .push_back(PauseTransition {
                    at: self.at,
                    wall_time: self.wall_time,
                    is_paused: self.is_paused,
                });
        }
    }
}

#[derive(Debug)]
struct PauseState {
    is_paused: bool,
    is_tracking: bool,
    active_game_id: Option<i32>,
    tracking_session: Option<TrackingSession>,
    tracking_owner: Option<TrackingOwner>,
    next_tracking_owner: u64,
    pause_transitions: VecDeque<PauseTransition>,
}

#[derive(Clone)]
pub struct PauseManager {
    state: Arc<Mutex<PauseState>>,
    ownership_transition: Arc<Mutex<()>>,
}

impl PauseManager {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(PauseState {
                is_paused: false,
                is_tracking: false,
                active_game_id: None,
                tracking_session: None,
                tracking_owner: None,
                next_tracking_owner: 0,
                pause_transitions: VecDeque::new(),
            })),
            ownership_transition: Arc::new(Mutex::new(())),
        }
    }

    pub fn is_paused(&self) -> bool {
        lock_state(&self.state).is_paused
    }

    pub fn is_tracking(&self) -> bool {
        lock_state(&self.state).is_tracking
    }

    pub fn begin_tracking(&self, game_id: i32) -> (TrackingOwner, TrackingOwnerGuard<'_>) {
        let transition_guard = lock_transition(&self.ownership_transition);
        let mut state = lock_state(&self.state);
        state.next_tracking_owner = state.next_tracking_owner.wrapping_add(1);
        if state.next_tracking_owner == 0 {
            state.next_tracking_owner = 1;
        }

        let owner = TrackingOwner(state.next_tracking_owner);
        state.is_paused = false;
        state.is_tracking = true;
        state.active_game_id = Some(game_id);
        state.tracking_session = None;
        state.tracking_owner = Some(owner);
        state.pause_transitions.clear();
        drop(state);

        (
            owner,
            TrackingOwnerGuard {
                _guard: transition_guard,
            },
        )
    }

    pub fn set_tracking_session_if_owner(
        &self,
        owner: TrackingOwner,
        game_id: i32,
        process_id: u32,
    ) -> bool {
        // Callers must not hold an ownership guard while replacing the target PID.
        let _transition_guard = lock_transition(&self.ownership_transition);
        let mut state = lock_state(&self.state);
        if state.tracking_owner != Some(owner) {
            return false;
        }

        state.tracking_session = Some(TrackingSession {
            game_id,
            process_id,
        });
        state.active_game_id = Some(game_id);
        state.is_tracking = true;
        true
    }

    /// Keeps both the owner and target PID stable during synchronous input delivery.
    pub fn tracking_game_guard(
        &self,
        game_id: i32,
        expected_process_id: Option<u32>,
    ) -> Option<(TrackingSession, TrackingOwnerGuard<'_>)> {
        let transition_guard = lock_transition(&self.ownership_transition);
        let state = lock_state(&self.state);
        if !state.is_tracking
            || state.active_game_id != Some(game_id)
            || state.tracking_owner.is_none()
        {
            return None;
        }
        let session = state.tracking_session.as_ref()?;
        if session.game_id != game_id
            || expected_process_id.is_some_and(|pid| session.process_id != pid)
        {
            return None;
        }
        let session = session.clone();
        drop(state);
        Some((
            session,
            TrackingOwnerGuard {
                _guard: transition_guard,
            },
        ))
    }

    /// Waits for a toggle guard to commit/rollback before observing its timeline.
    pub(crate) fn take_pause_transitions(
        &self,
        owner: TrackingOwner,
    ) -> Option<(Vec<PauseTransition>, Instant, DateTime<Local>)> {
        let _transition_guard = lock_transition(&self.ownership_transition);
        let mut state = lock_state(&self.state);
        if state.tracking_owner != Some(owner) {
            return None;
        }
        Some((
            state.pause_transitions.drain(..).collect(),
            Instant::now(),
            Local::now(),
        ))
    }

    pub fn current_owner_guard(&self, owner: TrackingOwner) -> Option<TrackingOwnerGuard<'_>> {
        let transition_guard = lock_transition(&self.ownership_transition);
        let state = lock_state(&self.state);
        let is_current_owner = state.tracking_owner == Some(owner);
        drop(state);

        if !is_current_owner {
            return None;
        }

        Some(TrackingOwnerGuard {
            _guard: transition_guard,
        })
    }

    pub fn finish_tracking_if_owner(&self, owner: TrackingOwner) -> Option<TrackingOwnerGuard<'_>> {
        let transition_guard = lock_transition(&self.ownership_transition);
        let mut state = lock_state(&self.state);
        if state.tracking_owner != Some(owner) {
            return None;
        }

        state.is_tracking = false;
        state.is_paused = false;
        state.active_game_id = None;
        state.tracking_session = None;
        state.tracking_owner = None;
        drop(state);

        Some(TrackingOwnerGuard {
            _guard: transition_guard,
        })
    }

    pub fn tracking_session(&self) -> Option<TrackingSession> {
        lock_state(&self.state).tracking_session.clone()
    }

    pub fn active_game_id(&self) -> Option<i32> {
        lock_state(&self.state).active_game_id
    }

    pub fn toggle(&self) -> Result<PauseToggleGuard<'_>, String> {
        let transition_guard = lock_transition(&self.ownership_transition);
        let mut state = lock_state(&self.state);
        if !state.is_tracking {
            return Err("No active game tracking session".to_string());
        }

        let previous_is_paused = state.is_paused;
        state.is_paused = !state.is_paused;
        let is_paused = state.is_paused;
        drop(state);

        Ok(PauseToggleGuard {
            previous_is_paused,
            is_paused,
            state: &self.state,
            at: Instant::now(),
            wall_time: Local::now(),
            rolled_back: false,
            _owner_guard: TrackingOwnerGuard {
                _guard: transition_guard,
            },
        })
    }

    pub fn resume(&self) -> Result<PauseToggleGuard<'_>, String> {
        let transition_guard = lock_transition(&self.ownership_transition);
        let mut state = lock_state(&self.state);
        if !state.is_tracking {
            return Err("No active game tracking session".to_string());
        }

        let previous_is_paused = state.is_paused;
        state.is_paused = false;
        drop(state);

        Ok(PauseToggleGuard {
            previous_is_paused,
            is_paused: false,
            state: &self.state,
            at: Instant::now(),
            wall_time: Local::now(),
            rolled_back: false,
            _owner_guard: TrackingOwnerGuard {
                _guard: transition_guard,
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn begin_tracking(manager: &PauseManager) -> TrackingOwner {
        let (owner, owner_guard) = manager.begin_tracking(1);
        drop(owner_guard);
        owner
    }

    #[test]
    fn transitions_record_only_committed_changes_and_are_drained_once() {
        let manager = PauseManager::new();
        let owner = begin_tracking(&manager);
        manager.toggle().unwrap().rollback();
        assert!(manager.take_pause_transitions(owner).unwrap().0.is_empty());
        manager.toggle().unwrap();
        manager.resume().unwrap();
        manager.resume().unwrap();
        let transitions = manager.take_pause_transitions(owner).unwrap().0;
        assert_eq!(transitions.len(), 2);
        assert!(transitions[0].is_paused);
        assert!(!transitions[1].is_paused);
        assert!(transitions[0].at <= transitions[1].at);
        assert!(manager.take_pause_transitions(owner).unwrap().0.is_empty());
        let next_owner = begin_tracking(&manager);
        assert!(manager.take_pause_transitions(owner).is_none());
        assert!(manager
            .take_pause_transitions(next_owner)
            .unwrap()
            .0
            .is_empty());
    }

    #[test]
    fn input_guard_requires_the_current_game_and_process() {
        let manager = PauseManager::new();
        let owner = begin_tracking(&manager);
        assert!(manager.tracking_game_guard(1, None).is_none());
        assert!(manager.set_tracking_session_if_owner(owner, 1, 10));
        assert!(manager.tracking_game_guard(2, None).is_none());
        assert!(manager.tracking_game_guard(1, Some(11)).is_none());
        assert!(manager.tracking_game_guard(1, Some(10)).is_some());
        begin_tracking(&manager);
        assert!(manager.tracking_game_guard(1, None).is_none());
    }

    #[test]
    fn test_new_creates_unpaused_not_tracking() {
        let manager = PauseManager::new();
        assert!(!manager.is_paused());
        assert!(!manager.is_tracking());
        assert_eq!(manager.active_game_id(), None);
    }

    #[test]
    fn begin_tracking_exposes_the_game_before_process_discovery() {
        let manager = PauseManager::new();
        let (_owner, owner_guard) = manager.begin_tracking(42);
        drop(owner_guard);

        assert_eq!(manager.active_game_id(), Some(42));
        assert_eq!(manager.tracking_session(), None);
    }

    #[test]
    fn test_finish_tracking_resets_pause_and_session() {
        let manager = PauseManager::new();

        let owner = begin_tracking(&manager);
        manager.set_tracking_session_if_owner(owner, 12, 34);
        manager.toggle().unwrap();
        assert!(manager.is_paused());
        assert_eq!(
            manager.tracking_session(),
            Some(TrackingSession {
                game_id: 12,
                process_id: 34
            })
        );

        let finish_guard = manager.finish_tracking_if_owner(owner).unwrap();
        assert!(!manager.is_tracking());
        assert!(!manager.is_paused());
        assert_eq!(manager.tracking_session(), None);
        assert_eq!(manager.active_game_id(), None);
        drop(finish_guard);
    }

    #[test]
    fn test_set_tracking_session_marks_tracking() {
        let manager = PauseManager::new();

        let owner = begin_tracking(&manager);
        manager.set_tracking_session_if_owner(owner, 1, 2);

        assert!(manager.is_tracking());
        assert_eq!(
            manager.tracking_session(),
            Some(TrackingSession {
                game_id: 1,
                process_id: 2
            })
        );
    }

    #[test]
    fn test_toggle_fails_when_not_tracking() {
        let manager = PauseManager::new();

        let result = manager.toggle();
        assert!(result.is_err());
        assert_eq!(result.unwrap_err(), "No active game tracking session");
    }

    #[test]
    fn test_toggle_switches_pause_state() {
        let manager = PauseManager::new();
        begin_tracking(&manager);

        let result1 = manager.toggle();
        assert!(result1.is_ok());
        assert!(result1.unwrap().is_paused()); // false -> true

        let result2 = manager.toggle();
        assert!(result2.is_ok());
        assert!(!result2.unwrap().is_paused()); // true -> false
    }

    #[test]
    fn resume_is_idempotent() {
        let manager = PauseManager::new();
        begin_tracking(&manager);
        manager.toggle().unwrap();

        assert!(!manager.resume().unwrap().is_paused());
        assert!(!manager.resume().unwrap().is_paused());
        assert!(!manager.is_paused());
    }

    #[test]
    fn failed_resume_restores_the_previous_state() {
        let manager = PauseManager::new();
        begin_tracking(&manager);
        manager.toggle().unwrap();

        manager.resume().unwrap().rollback();
        assert!(manager.is_paused());

        manager.resume().unwrap();
        manager.resume().unwrap().rollback();
        assert!(!manager.is_paused());
    }

    #[test]
    fn rollback_restores_pause_state_after_a_failed_external_transition() {
        let manager = PauseManager::new();
        begin_tracking(&manager);

        let pause_guard = manager.toggle().unwrap();
        assert!(manager.is_paused());
        pause_guard.rollback();
        assert!(!manager.is_paused());

        let pause_guard = manager.toggle().unwrap();
        drop(pause_guard);
        let resume_guard = manager.toggle().unwrap();
        assert!(!manager.is_paused());
        resume_guard.rollback();
        assert!(manager.is_paused());
    }

    #[test]
    fn stale_owner_cannot_replace_or_finish_the_current_session() {
        use std::cell::Cell;

        let manager = PauseManager::new();
        let stale_owner = begin_tracking(&manager);
        assert!(manager.set_tracking_session_if_owner(stale_owner, 1, 10));
        manager.toggle().unwrap();

        let current_owner = begin_tracking(&manager);
        assert!(!manager.is_paused());
        assert_eq!(manager.tracking_session(), None);
        assert!(!manager.set_tracking_session_if_owner(stale_owner, 1, 11));
        assert!(manager.set_tracking_session_if_owner(current_owner, 2, 20));
        manager.toggle().unwrap();

        let stale_action_ran = Cell::new(false);
        if manager.current_owner_guard(stale_owner).is_some() {
            stale_action_ran.set(true);
        }
        assert!(!stale_action_ran.get());
        {
            let _owner_guard = manager.current_owner_guard(current_owner).unwrap();
            assert!(manager.is_tracking());
        }

        let stale_cleanup_ran = Cell::new(false);
        if manager.finish_tracking_if_owner(stale_owner).is_some() {
            stale_cleanup_ran.set(true);
        }

        assert!(!stale_cleanup_ran.get());
        assert!(manager.is_tracking());
        assert!(manager.is_paused());
        assert_eq!(
            manager.tracking_session(),
            Some(TrackingSession {
                game_id: 2,
                process_id: 20
            })
        );
    }

    #[test]
    fn owner_guard_serializes_a_competing_owner_transition() {
        use std::sync::{mpsc, Arc};
        use std::thread;
        use std::time::Duration;

        let manager = Arc::new(PauseManager::new());
        let owner = begin_tracking(&manager);
        let owner_guard = manager.current_owner_guard(owner).unwrap();
        assert!(manager.is_tracking());

        let (started_tx, started_rx) = mpsc::channel();
        let (finished_tx, finished_rx) = mpsc::channel();
        let competing_manager = manager.clone();
        let competing_thread = thread::spawn(move || {
            started_tx.send(()).unwrap();
            let (next_owner, owner_guard) = competing_manager.begin_tracking(2);
            drop(owner_guard);
            finished_tx.send(next_owner).unwrap();
        });

        started_rx.recv().unwrap();
        assert!(finished_rx.recv_timeout(Duration::from_millis(50)).is_err());

        drop(owner_guard);
        let next_owner = finished_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        competing_thread.join().unwrap();

        assert!(!manager.set_tracking_session_if_owner(owner, 1, 10));
        assert!(manager.set_tracking_session_if_owner(next_owner, 2, 20));
    }

    #[test]
    fn begin_guard_serializes_a_competing_toggle() {
        use std::sync::{mpsc, Arc};
        use std::thread;
        use std::time::Duration;

        let manager = Arc::new(PauseManager::new());
        begin_tracking(&manager);
        manager.toggle().unwrap();
        let (_owner, begin_guard) = manager.begin_tracking(2);
        assert!(!manager.is_paused());

        let (started_tx, started_rx) = mpsc::channel();
        let (finished_tx, finished_rx) = mpsc::channel();
        let competing_manager = manager.clone();
        let competing_thread = thread::spawn(move || {
            started_tx.send(()).unwrap();
            let toggle_guard = competing_manager.toggle().unwrap();
            let is_paused = toggle_guard.is_paused();
            drop(toggle_guard);
            finished_tx.send(is_paused).unwrap();
        });

        started_rx.recv().unwrap();
        assert!(finished_rx.recv_timeout(Duration::from_millis(50)).is_err());

        drop(begin_guard);
        assert!(finished_rx.recv_timeout(Duration::from_secs(1)).unwrap());
        competing_thread.join().unwrap();
        assert!(manager.is_paused());
    }
}
