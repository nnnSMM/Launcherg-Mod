//! One published fullscreen view. Only the renderer owns the pipeline. UI
//! windows borrow its geometry and can request a copy of a completed frame.
use super::{gpu::Pipeline, Layout};
use anyhow::{Context, Result};
use std::{
    sync::{
        atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, POINT, RECT, WPARAM},
    UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::*},
};

static CURRENT: Mutex<Option<Arc<Display>>> = Mutex::new(None);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

type Reply = mpsc::Sender<Result<super::gpu::Snapshot>>;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Focus {
    Game,
    Memo(HWND),
    Switching,
    Lost,
}

pub(crate) struct Display {
    pub id: u64,
    pub game: HWND,
    pub overlay: HWND,
    pub(super) layout: Layout,
    pub(super) enabled: Arc<AtomicBool>,
    memo: AtomicIsize,
    handoff: Mutex<Option<Instant>>,
    shots: SyncSender<Reply>,
}

pub(crate) fn current() -> Option<Arc<Display>> {
    CURRENT
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .filter(|d| d.enabled.load(Ordering::Acquire))
        .cloned()
}

pub(crate) fn for_game(hwnd: isize) -> Option<Arc<Display>> {
    current().filter(|d| d.game.0 == hwnd)
}

impl Display {
    // Resolve exactly the explicitly scaled source or the memo attached to
    // this display. Never pick a game just because it is the only one running.
    pub fn control_source(&self, foreground: HWND) -> Option<HWND> {
        (foreground.0 != 0
            && self.enabled.load(Ordering::Acquire)
            && (foreground == self.game || foreground == self.memo()))
        .then_some(self.game)
    }

    pub(super) fn new(
        game: HWND,
        overlay: HWND,
        layout: &Layout,
        enabled: Arc<AtomicBool>,
    ) -> (Arc<Self>, Receiver<Reply>) {
        let (shots, requests) = mpsc::sync_channel(1);
        (
            Arc::new(Self {
                id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
                game,
                overlay,
                layout: layout.clone(),
                enabled,
                memo: AtomicIsize::new(0),
                handoff: Mutex::new(None),
                shots,
            }),
            requests,
        )
    }

    pub(super) fn publish(self: &Arc<Self>) -> Published {
        *CURRENT.lock().unwrap_or_else(|e| e.into_inner()) = Some(self.clone());
        Published(self.clone())
    }

    pub(super) fn memo(&self) -> HWND {
        HWND(self.memo.load(Ordering::Acquire))
    }

    // Sample foreground only once on each iteration. A memo can open or
    // close on the UI thread while GetForegroundWindow is in progress.
    pub(super) fn focus(&self) -> Focus {
        let before = self.memo();
        let foreground = unsafe { GetForegroundWindow() };
        self.classify(before, foreground)
    }

    fn classify(&self, before: HWND, foreground: HWND) -> Focus {
        let memo = self.memo();
        if self.switching(foreground) {
            return Focus::Switching;
        }
        if foreground.0 == 0
            || (foreground != self.game && foreground != before && foreground != memo)
        {
            return Focus::Lost;
        }
        if before != memo {
            return Focus::Switching;
        }
        if memo.0 != 0 {
            Focus::Memo(memo)
        } else {
            Focus::Game
        }
    }

    // Windows can temporarily report no foreground window while activating
    // another thread. Never extend the exception to an unrelated HWND.
    pub(super) fn switching(&self, foreground: HWND) -> bool {
        foreground.0 == 0
            && self
                .handoff
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .is_some_and(|at| at.elapsed() < Duration::from_millis(200))
    }

    fn begin_handoff(&self) {
        *self.handoff.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    }

    pub fn attach_memo(&self, hwnd: HWND) -> bool {
        let slot = CURRENT.lock().unwrap_or_else(|e| e.into_inner());
        if !slot.as_ref().is_some_and(|d| d.id == self.id)
            || !self.enabled.load(Ordering::Acquire)
            || unsafe { GetForegroundWindow() } != self.game
        {
            return false;
        }
        if self
            .memo
            .compare_exchange(0, hwnd.0, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return false;
        }
        self.begin_handoff();
        true
    }

    pub fn return_from_memo(&self, hwnd: HWND) {
        if hwnd.0 == 0 || self.memo() != hwnd {
            return;
        }
        self.begin_handoff();
        // The close request precedes destruction. Never take focus from a
        // different application if the user already switched away.
        unsafe {
            if GetForegroundWindow() == hwnd {
                let _ = SetForegroundWindow(self.game);
            }
        }
    }

    pub fn detach_memo(&self, hwnd: HWND) {
        let _ = self
            .memo
            .compare_exchange(hwnd.0, 0, Ordering::AcqRel, Ordering::Acquire);
    }

    pub fn cursor(&self, point: POINT) -> POINT {
        if self.memo().0 == 0 {
            self.layout.project(point)
        } else {
            point
        }
    }

    pub fn content(&self) -> RECT {
        let Layout {
            screen, content: r, ..
        } = &self.layout;
        RECT {
            left: screen.left + r.left,
            right: screen.left + r.right,
            top: screen.top + r.top,
            bottom: screen.top + r.bottom,
        }
    }

    pub fn dpi_scale(&self) -> f64 {
        f64::from(unsafe { GetDpiForWindow(self.overlay) }.max(96)) / 96.
    }

    pub fn capture(&self) -> Result<image::RgbaImage> {
        anyhow::ensure!(
            for_game(self.game.0).is_some_and(|d| d.id == self.id),
            "Fullscreen capture is no longer current"
        );
        let (send, receive) = mpsc::channel();
        self.shots
            .try_send(send)
            .map_err(|_| anyhow::anyhow!("Fullscreen capture unavailable"))?;
        unsafe {
            let _ = PostMessageW(self.overlay, WM_NULL, WPARAM(0), LPARAM(0));
        }
        let copy = receive
            .recv_timeout(Duration::from_secs(3))
            .context("Fullscreen capture stopped")??;
        copy.pixels()
    }

    pub(super) fn service(&self, requests: &Receiver<Reply>, pipeline: &Pipeline) {
        if let Ok(reply) = requests.try_recv() {
            let result = pipeline.snapshot(&self.layout);
            let _ = reply.send(result);
        }
    }
}

pub(super) struct Published(Arc<Display>);

impl Drop for Published {
    fn drop(&mut self) {
        let mut slot = CURRENT.lock().unwrap_or_else(|e| e.into_inner());
        if slot.as_ref().is_some_and(|d| d.id == self.0.id) {
            *slot = None;
        }
        drop(slot);
        let memo = self.0.memo();
        if memo.0 != 0 {
            unsafe {
                let mut pid = 0;
                GetWindowThreadProcessId(memo, Some(&mut pid));
                if pid != std::process::id() {
                    return;
                }
                let _ = PostMessageW(memo, WM_CLOSE, WPARAM(0), LPARAM(0));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_shot_cannot_read_a_reopened_view_of_the_same_window() {
        let rect = RECT {
            right: 80,
            bottom: 60,
            ..Default::default()
        };
        let layout = Layout::fit(rect, rect).unwrap();
        let game = HWND(-401);
        let open = || {
            Display::new(
                game,
                HWND::default(),
                &layout,
                Arc::new(AtomicBool::new(true)),
            )
        };
        let (first, pending) = open();
        let old = first.publish();
        let (next, new_pending) = open();
        let current = next.publish();
        drop(old);
        assert!(first.capture().is_err());
        assert!(pending.try_recv().is_err() && new_pending.try_recv().is_err());
        assert_eq!(for_game(game.0).unwrap().id, next.id);
        drop(current);
        assert!(for_game(game.0).is_none());
    }

    #[test]
    fn only_the_registered_memo_keeps_focus_and_uses_physical_coordinates() {
        let game = HWND(41);
        let layout = Layout::fit(
            RECT {
                left: -1920,
                top: -120,
                right: 0,
                bottom: 960,
            },
            RECT {
                left: -1200,
                top: 100,
                right: -400,
                bottom: 700,
            },
        )
        .unwrap();
        let (d, _rx) = Display::new(game, HWND(42), &layout, Arc::new(AtomicBool::new(true)));
        let origin = POINT { x: -1200, y: 100 };
        let memo = HWND(43);
        assert_eq!(d.control_source(game), Some(game));
        assert_eq!(d.control_source(memo), None);
        assert_eq!(d.control_source(HWND(0)), None);
        assert_eq!(d.classify(HWND(0), game), Focus::Game);
        assert_eq!(d.classify(HWND(0), memo), Focus::Lost);
        assert_eq!(d.classify(HWND(0), HWND(0)), Focus::Lost);
        assert!(!d.switching(HWND(0)));
        assert_eq!(d.cursor(origin), POINT { x: -1680, y: -120 });
        assert_eq!(
            d.content(),
            RECT {
                left: -1680,
                top: -120,
                right: -240,
                bottom: 960
            }
        );
        d.memo.store(memo.0, Ordering::Release);
        d.begin_handoff();
        assert_eq!(d.control_source(memo), Some(game));
        assert_eq!(d.control_source(HWND(44)), None);
        assert!(d.switching(HWND(0)));
        assert!(!d.switching(HWND(44)));
        assert_eq!(d.classify(memo, memo), Focus::Memo(memo));
        assert_eq!(d.classify(HWND(0), memo), Focus::Switching);
        assert_eq!(d.classify(memo, HWND(0)), Focus::Switching);
        assert_eq!(d.classify(memo, HWND(44)), Focus::Lost);
        d.detach_memo(HWND(44));
        assert_eq!(d.cursor(origin), origin);
        d.detach_memo(memo);
        assert_eq!(d.control_source(memo), None);
        d.enabled.store(false, Ordering::Release);
        assert_eq!(d.control_source(game), None);
        assert_eq!(d.classify(memo, memo), Focus::Switching);
        assert_eq!(d.classify(memo, HWND(44)), Focus::Lost);
        assert_eq!(d.classify(HWND(0), memo), Focus::Lost);
        *d.handoff.lock().unwrap() = Some(Instant::now() - Duration::from_secs(1));
        assert!(!d.switching(HWND(0)));
    }
}
