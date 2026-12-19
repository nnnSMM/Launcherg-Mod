use std::future::Future;

use serde_json::{json, Value};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    time::{self, Instant},
};

const HANDSHAKE: u32 = 0;
const FRAME: u32 = 1;
const CLOSE: u32 = 2;
const PING: u32 = 3;
const PONG: u32 = 4;
const MAX_PAYLOAD: usize = 64 * 1024;

async fn before_deadline<T>(
    deadline: Instant,
    work: impl Future<Output = Result<T, Error>>,
) -> Result<T, Error> {
    if Instant::now() >= deadline {
        return Err(Error::Timeout);
    }
    tokio::select! { biased;
        _ = time::sleep_until(deadline) => Err(Error::Timeout),
        result = work => result,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Error {
    Disconnected,
    Timeout,
    Protocol,
    Rejected,
    Permanent,
}

#[cfg(windows)]
pub(crate) type Pipe = tokio::net::windows::named_pipe::NamedPipeClient;
#[cfg(not(windows))]
pub(crate) type Pipe = tokio::io::DuplexStream;

#[cfg(windows)]
fn open_pipe(path: &str) -> std::io::Result<Pipe> {
    use tokio::net::windows::named_pipe::ClientOptions;
    use windows::Win32::Storage::FileSystem::SECURITY_IDENTIFICATION;

    ClientOptions::new()
        .security_qos_flags(SECURITY_IDENTIFICATION.0)
        .open(path)
}

pub(crate) fn connect() -> Result<Connection<Pipe>, Error> {
    #[cfg(windows)]
    {
        for index in 0..10 {
            // SECURITY_IDENTIFICATION prevents a local pipe server from impersonating this process.
            if let Ok(pipe) = open_pipe(&format!(r"\\.\pipe\discord-ipc-{index}")) {
                return Ok(Connection::new(pipe));
            }
        }
    }
    Err(Error::Disconnected)
}

pub(crate) struct Connection<S> {
    stream: S,
    header: [u8; 8],
    header_read: usize,
    body: Vec<u8>,
    body_read: usize,
}

impl<S: AsyncRead + AsyncWrite + Unpin> Connection<S> {
    pub(crate) fn new(stream: S) -> Self {
        Self {
            stream,
            header: [0; 8],
            header_read: 0,
            body: Vec::new(),
            body_read: 0,
        }
    }

    async fn send(&mut self, op: u32, body: &[u8]) -> Result<(), Error> {
        if body.len() > MAX_PAYLOAD {
            return Err(Error::Protocol);
        }
        let mut header = [0; 8];
        header[..4].copy_from_slice(&op.to_le_bytes());
        header[4..].copy_from_slice(&(body.len() as u32).to_le_bytes());
        self.stream
            .write_all(&header)
            .await
            .map_err(|_| Error::Disconnected)?;
        self.stream
            .write_all(body)
            .await
            .map_err(|_| Error::Disconnected)
    }

    // Only reads are interrupted in the idle select. Keep their progress on the connection.
    async fn read_frame(&mut self) -> Result<(u32, Vec<u8>), Error> {
        while self.header_read < self.header.len() {
            let count = self
                .stream
                .read(&mut self.header[self.header_read..])
                .await
                .map_err(|_| Error::Disconnected)?;
            if count == 0 {
                return Err(Error::Disconnected);
            }
            self.header_read += count;
        }
        let opcode = u32::from_le_bytes(self.header[..4].try_into().unwrap());
        let len = u32::from_le_bytes(self.header[4..].try_into().unwrap()) as usize;
        if len > MAX_PAYLOAD {
            return Err(Error::Protocol);
        }
        self.body.resize(len, 0);
        while self.body_read < len {
            let count = self
                .stream
                .read(&mut self.body[self.body_read..])
                .await
                .map_err(|_| Error::Disconnected)?;
            if count == 0 {
                return Err(Error::Disconnected);
            }
            self.body_read += count;
        }
        self.header_read = 0;
        self.body_read = 0;
        Ok((opcode, std::mem::take(&mut self.body)))
    }

    fn frame_error(message: &Value) -> Error {
        let code = message.get("data").unwrap_or(message)["code"].as_i64();
        match code {
            Some(4000 | 4002 | 4004 | 4006..=4010) => Error::Permanent,
            _ => Error::Rejected,
        }
    }

    async fn handle_frame(&mut self, op: u32, body: Vec<u8>) -> Result<Option<Value>, Error> {
        match op {
            PING => {
                self.send(PONG, &body).await?;
                Ok(None)
            }
            PONG => Ok(None),
            FRAME => serde_json::from_slice(&body)
                .map(Some)
                .map_err(|_| Error::Protocol),
            CLOSE => {
                let code = serde_json::from_slice::<Value>(&body)
                    .ok()
                    .and_then(|message| message["code"].as_i64());
                Err(if matches!(code, Some(4000 | 4001 | 4003..=4005)) {
                    Error::Permanent
                } else {
                    Error::Disconnected
                })
            }
            _ => Err(Error::Protocol),
        }
    }

    async fn next_message(&mut self) -> Result<Option<Value>, Error> {
        let (op, body) = self.read_frame().await?;
        self.handle_frame(op, body).await
    }

    pub(crate) async fn ready(
        &mut self,
        application_id: &str,
        deadline: Instant,
    ) -> Result<(), Error> {
        before_deadline(deadline, async {
            self.send(
                HANDSHAKE,
                json!({ "v": 1, "client_id": application_id })
                    .to_string()
                    .as_bytes(),
            )
            .await?;
            loop {
                if let Some(message) = self.next_message().await? {
                    match message["evt"].as_str() {
                        Some("READY") if message["cmd"] == "DISPATCH" => return Ok(()),
                        Some("ERROR") => return Err(Self::frame_error(&message)),
                        _ => {}
                    }
                }
            }
        })
        .await
    }

    pub(crate) async fn activity(
        &mut self,
        activity: Option<&Value>,
        deadline: Instant,
    ) -> Result<(), Error> {
        let nonce = uuid::Uuid::new_v4().to_string();
        let request = json!({
            "cmd": "SET_ACTIVITY",
            "args": { "pid": std::process::id(), "activity": activity },
            "nonce": nonce,
        });
        before_deadline(deadline, async {
            self.send(FRAME, request.to_string().as_bytes()).await?;
            loop {
                if let Some(message) = self.next_message().await? {
                    if message["nonce"] == nonce && message["cmd"] == "SET_ACTIVITY" {
                        return if message["evt"] == "ERROR" {
                            Err(Self::frame_error(&message))
                        } else if message["evt"].is_null() {
                            Ok(())
                        } else {
                            Err(Error::Protocol)
                        };
                    }
                }
            }
        })
        .await
    }

    pub(crate) async fn idle(&mut self) -> Result<IdleFrame, Error> {
        let (op, body) = self.read_frame().await?;
        Ok(IdleFrame(op, body))
    }

    pub(crate) async fn handle_idle(
        &mut self,
        frame: IdleFrame,
        deadline: Instant,
    ) -> Result<(), Error> {
        before_deadline(deadline, self.handle_frame(frame.0, frame.1)).await?;
        Ok(())
    }
}

pub(crate) struct IdleFrame(u32, Vec<u8>);

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(op: u32, bytes: &[u8]) -> Vec<u8> {
        let mut packet = Vec::new();
        packet.extend_from_slice(&op.to_le_bytes());
        packet.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        packet.extend_from_slice(bytes);
        packet
    }

    #[tokio::test(start_paused = true)]
    async fn an_expired_deadline_writes_neither_handshake_nor_clear() {
        use futures::FutureExt;
        let (client, mut server) = tokio::io::duplex(1024);
        let mut client = Connection::new(client);
        let expired = Instant::now();
        assert_eq!(client.ready("1", expired).await, Err(Error::Timeout));
        assert_eq!(client.activity(None, expired).await, Err(Error::Timeout));
        assert!(server.read_u8().now_or_never().is_none());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_named_pipe_round_trip_uses_only_the_client_pid() {
        let path = format!(r"\\.\pipe\launcherg-discord-test-{}", uuid::Uuid::new_v4());
        let server = tokio::net::windows::named_pipe::ServerOptions::new()
            .first_pipe_instance(true)
            .reject_remote_clients(true)
            .create(&path)
            .unwrap();
        let mut client = Connection::new(open_pipe(&path).unwrap());
        server.connect().await.unwrap();
        let mut server = Connection::new(server);
        let fake = async {
            let (opcode, hello) = server.read_frame().await.unwrap();
            assert_eq!(opcode, HANDSHAKE);
            assert_eq!(
                serde_json::from_slice::<Value>(&hello).unwrap()["client_id"],
                "1"
            );
            server
                .send(FRAME, br#"{"cmd":"DISPATCH","evt":"READY"}"#)
                .await
                .unwrap();
            let (_, body) = server.read_frame().await.unwrap();
            let message: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(message["args"]["pid"], std::process::id());
            assert!(message["args"]["activity"].is_null());
            server
                .send(
                    FRAME,
                    json!({"cmd":"SET_ACTIVITY","nonce":message["nonce"],"evt":null})
                        .to_string()
                        .as_bytes(),
                )
                .await
                .unwrap();
        };
        let worker = async {
            let deadline = Instant::now() + std::time::Duration::from_secs(3);
            client.ready("1", deadline).await.unwrap();
            client.activity(None, deadline).await.unwrap();
        };
        tokio::join!(fake, worker);
    }

    #[tokio::test]
    async fn every_partial_frame_survives_a_cancelled_idle_read() {
        let body = b"{\"evt\":\"READY\",\"cmd\":\"DISPATCH\"}";
        let bytes = frame(FRAME, body);
        for split in 0..bytes.len() {
            let (peer, mut server) = tokio::io::duplex(512);
            let mut client = Connection::new(peer);
            server.write_all(&bytes[..split]).await.unwrap();
            assert!(futures::FutureExt::now_or_never(client.idle()).is_none());
            server.write_all(&bytes[split..]).await.unwrap();
            assert_eq!(client.read_frame().await.unwrap(), (FRAME, body.to_vec()));
        }
    }

    #[tokio::test]
    async fn validates_size_and_distinguishes_close_from_request_errors() {
        let (peer, mut server) = tokio::io::duplex(512);
        let mut client = Connection::new(peer);
        server.write_u32_le(FRAME).await.unwrap();
        server.write_u32_le((MAX_PAYLOAD + 1) as u32).await.unwrap();
        assert_eq!(client.read_frame().await.unwrap_err(), Error::Protocol);
        assert_eq!(client.body.capacity(), 0);
        assert_eq!(
            client
                .handle_frame(CLOSE, br#"{"code":4002}"#.to_vec())
                .await
                .unwrap_err(),
            Error::Disconnected
        );
        assert_eq!(
            client
                .handle_frame(CLOSE, br#"{"code":4004}"#.to_vec())
                .await
                .unwrap_err(),
            Error::Permanent
        );
        assert_eq!(
            Connection::<tokio::io::DuplexStream>::frame_error(&json!({"data":{"code":4002}})),
            Error::Permanent
        );
        assert_eq!(
            Connection::<tokio::io::DuplexStream>::frame_error(&json!({"data":{"code":4007}})),
            Error::Permanent
        );
    }

    #[tokio::test(start_paused = true)]
    async fn matches_ready_nonce_and_command_and_answers_ping_without_extending_deadline() {
        let (peer, server) = tokio::io::duplex(4096);
        let mut client = Connection::new(peer);
        let mut server = Connection::new(server);
        let fake = async {
            let (op, _) = server.read_frame().await.unwrap();
            assert_eq!(op, HANDSHAKE);
            server.send(PING, b"same bytes").await.unwrap();
            assert_eq!(
                server.read_frame().await.unwrap(),
                (PONG, b"same bytes".to_vec())
            );
            server
                .send(FRAME, br#"{"cmd":"DISPATCH","evt":"READY"}"#)
                .await
                .unwrap();
            let (op, body) = server.read_frame().await.unwrap();
            assert_eq!(op, FRAME);
            let request: Value = serde_json::from_slice(&body).unwrap();
            assert!(request["args"]["activity"].is_null());
            let nonce = &request["nonce"];
            server
                .send(
                    FRAME,
                    json!({"cmd":"SET_ACTIVITY","nonce":"other"})
                        .to_string()
                        .as_bytes(),
                )
                .await
                .unwrap();
            server
                .send(
                    FRAME,
                    json!({"cmd":"DISPATCH","nonce":nonce})
                        .to_string()
                        .as_bytes(),
                )
                .await
                .unwrap();
            time::sleep(std::time::Duration::from_secs(2)).await;
            server
                .send(
                    FRAME,
                    json!({"cmd":"SET_ACTIVITY","nonce":nonce,"evt":"ERROR","data":{"code":1000}})
                        .to_string()
                        .as_bytes(),
                )
                .await
                .unwrap();
            let (_, _) = server.read_frame().await.unwrap();
            for _ in 0..4 {
                time::sleep(std::time::Duration::from_secs(1)).await;
                server
                    .send(FRAME, br#"{"cmd":"DISPATCH","evt":"OTHER"}"#)
                    .await
                    .unwrap();
            }
        };
        let worker = async {
            let timeout = std::time::Duration::from_secs(3);
            client.ready("1", Instant::now() + timeout).await.unwrap();
            assert_eq!(
                client.activity(None, Instant::now() + timeout).await,
                Err(Error::Rejected)
            );
            let before = Instant::now();
            assert_eq!(
                client.activity(None, before + timeout).await,
                Err(Error::Timeout)
            );
            assert_eq!(Instant::now() - before, timeout);
        };
        tokio::join!(fake, worker);
    }
}
