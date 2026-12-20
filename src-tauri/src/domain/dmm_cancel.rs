//! DMM dispatches through an existing Player, so its child exit code does
//! not report a rejected Windows elevation prompt. Only inspect new records.
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::Duration,
};

pub struct DmmCancelWatch {
    file: File,
    target: PathBuf,
    pending: Vec<u8>,
    armed: bool,
}

impl DmmCancelWatch {
    pub(crate) fn start(target: &Path) -> Option<Self> {
        let log = dirs::config_dir()?.join("dmmgameplayer5/logs/dll.log");
        Self::open(&log, target)
    }

    fn open(log: &Path, target: &Path) -> Option<Self> {
        let mut file = File::open(log).ok()?;
        file.seek(SeekFrom::End(0)).ok()?;
        Some(Self { file, target: target.to_owned(), pending: Vec::new(), armed: false })
    }

    // None means the log is unavailable or ambiguous. Never release a game
    // on the generic cancellation line, which contains no game identity.
    fn poll(&mut self) -> Option<bool> {
        const LIMIT: usize = 64 * 1024;
        if self.file.metadata().ok()?.len() < self.file.stream_position().ok()? {
            return None;
        }
        (&mut self.file).take(LIMIT as u64 + 1).read_to_end(&mut self.pending).ok()?;
        if self.pending.len() > LIMIT {
            return None;
        }
        let Some(end) = self.pending.iter().rposition(|b| *b == b'\n') else {
            return Some(false);
        };
        for line in std::str::from_utf8(&self.pending[..=end]).ok()?.lines() {
            let Some(message) = line.split_once(" msg=")
                .and_then(|(_, encoded)| serde_json::from_str::<String>(encoded).ok()) else {
                if self.armed { return None }
                continue;
            };
            if let Some(path) = message.strip_prefix("Run as admin :") {
                if self.armed || Path::new(path).canonicalize().ok()? != self.target {
                    return None;
                }
                self.armed = true;
            } else if self.armed {
                // Only attribute a failure immediately following this exact
                // executable's Run as admin record, never an interleaved run.
                return (message == "shellExecuteW :: The operation was canceled by the user.").then_some(true);
            }
        }
        self.pending.drain(..=end);
        Some(false)
    }

    pub(crate) async fn cancelled(mut self) -> bool {
        loop {
            let Ok((watch, result)) = tokio::task::spawn_blocking(move || {
                let result = self.poll();
                (self, result)
            }).await else { return false };
            match result {
                Some(false) => self = watch,
                _ => return result == Some(true),
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn only_new_adjacent_cancellation_of_the_matching_executable_counts() {
        let file = std::env::temp_dir().join(format!("launcherg-{}.log", uuid::Uuid::new_v4()));
        let mut log = File::create(&file).unwrap();
        let target = std::env::current_exe().unwrap().canonicalize().unwrap();
        let run = format!("level=info msg={}\r\n", serde_json::json!(format!("Run as admin :{}", target.display())));
        let cancel = "level=error msg=\"shellExecuteW :: The operation was canceled by the user.\"\r\n";
        write!(log, "{run}{cancel}").unwrap();
        let mut watch = DmmCancelWatch::open(&file, &target).unwrap();
        assert_eq!(watch.poll(), Some(false));
        write!(log, "{cancel}").unwrap();
        assert_eq!(watch.poll(), Some(false));
        let mut other = DmmCancelWatch::open(&file, &file).unwrap();
        write!(log, "{run}{}", &cancel[..20]).unwrap();
        assert_eq!(watch.poll(), Some(false));
        assert_eq!(other.poll(), None);
        write!(log, "{}", &cancel[20..]).unwrap();
        assert_eq!(watch.poll(), Some(true));
        let mut mixed = DmmCancelWatch::open(&file, &target).unwrap();
        write!(log, "{run}{run}{cancel}").unwrap();
        assert_eq!(mixed.poll(), None);
        let mut malformed = DmmCancelWatch::open(&file, &target).unwrap();
        write!(log, "{run}level=info msg=invalid\n{cancel}").unwrap();
        assert_eq!(malformed.poll(), None);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    #[ignore = "read-only replay of a known DMM elevation refusal from its log offset"]
    fn replay_local_rejection_without_launching() {
        let target = PathBuf::from(std::env::var_os("LAUNCHERG_DMM_BODY").unwrap()).canonicalize().unwrap();
        let offset = std::env::var("LAUNCHERG_DMM_REJECT_OFFSET").unwrap().parse().unwrap();
        let mut watch = DmmCancelWatch::start(&target).unwrap();
        watch.file.seek(SeekFrom::Start(offset)).unwrap();
        assert_eq!(watch.poll(), Some(true));
    }
}
