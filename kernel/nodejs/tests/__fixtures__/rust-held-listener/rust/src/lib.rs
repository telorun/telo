//! Two echo servers serving the sockets a kernel holds for their ports through the
//! Rust SDK's claims: `tcp_echo` answers each chunk a connection sends with
//! `<who holds the socket>:<chunk>`, and `udp_echo` each datagram the same way.
//! Each takes a kernel hold and places it, and its claim's release, in the chain
//! `run` returns. A serving failure is written to stderr, where the test sees it.

use std::io::{Read, Write};
use std::sync::Arc;
use std::thread;

use telorun_sdk::{
    controller, inverse, ClaimedDatagramListener, ClaimedListener, Controller, ControllerError, EffectChain,
    HandedConnection, ResourceContext, Result, RunContext, Value,
};

fn listen_port(manifest: &Value) -> Result<u16> {
    manifest["listen"]["port"]
        .as_u64()
        .and_then(|port| u16::try_from(port).ok())
        .ok_or_else(|| ControllerError::new("ERR_FIXTURE_PORT", "listen.port is no port number"))
}

fn unheld(transport: &str, port: u16) -> ControllerError {
    ControllerError::new("ERR_FIXTURE_UNHELD", format!("no {transport} socket is held for port {port}"))
}

pub struct TcpEcho {
    port: u16,
}

#[controller(entry = "tcp_echo")]
// codeql[rust/access-invalid-pointer] napi-derive's generated unwrap starts from null_mut() and napi_unwrap fills it through an out-parameter, which this query cannot see
impl Controller for TcpEcho {
    fn create(manifest: Value, ctx: &dyn ResourceContext) -> Result<Self> {
        let _ = ctx;
        Ok(Self { port: listen_port(&manifest)? })
    }

    fn run(&self, ctx: &dyn RunContext) -> Result<EffectChain> {
        let hold = ctx.acquire_hold("tcp echo")?;
        let claim = Arc::new(ctx.claim_listener(self.port)?.ok_or_else(|| unheld("tcp", self.port))?);
        let serving = claim.clone();
        thread::spawn(move || accept_all(&serving));
        Ok(EffectChain::new()
            .effect("kernel hold", move || Ok(Some(hold)))
            .effect("held socket", move || Ok(inverse(move || claim.release()))))
    }
}

fn accept_all(claim: &ClaimedListener) {
    loop {
        match claim.accept() {
            Ok(Some(connection)) => {
                let supplier = claim.supplied_by().as_str();
                thread::spawn(move || {
                    if let Err(err) = echo(connection, supplier) {
                        eprintln!("tcp echo: {err}");
                    }
                });
            }
            Ok(None) => return,
            Err(err) => return eprintln!("tcp echo: {err}"),
        }
    }
}

fn echo(mut connection: HandedConnection, supplier: &str) -> Result<()> {
    let mut chunk = [0u8; 4096];
    loop {
        let read = connection.read(&mut chunk).map_err(|err| ControllerError::new("ERR_FIXTURE_READ", err.to_string()))?;
        if read == 0 {
            return connection.close(None);
        }
        let mut answer = format!("{supplier}:").into_bytes();
        answer.extend_from_slice(&chunk[..read]);
        connection.write_all(&answer).map_err(|err| ControllerError::new("ERR_FIXTURE_WRITE", err.to_string()))?;
    }
}

pub struct UdpEcho {
    port: u16,
}

#[controller(entry = "udp_echo")]
// codeql[rust/access-invalid-pointer] napi-derive's generated unwrap starts from null_mut() and napi_unwrap fills it through an out-parameter, which this query cannot see
impl Controller for UdpEcho {
    fn create(manifest: Value, ctx: &dyn ResourceContext) -> Result<Self> {
        let _ = ctx;
        Ok(Self { port: listen_port(&manifest)? })
    }

    fn run(&self, ctx: &dyn RunContext) -> Result<EffectChain> {
        let hold = ctx.acquire_hold("udp echo")?;
        let claim = Arc::new(ctx.claim_datagram_listener(self.port)?.ok_or_else(|| unheld("udp", self.port))?);
        let serving = claim.clone();
        thread::spawn(move || {
            if let Err(err) = answer_all(&serving) {
                eprintln!("udp echo: {err}");
            }
        });
        Ok(EffectChain::new()
            .effect("kernel hold", move || Ok(Some(hold)))
            .effect("held socket", move || Ok(inverse(move || claim.release()))))
    }
}

fn answer_all(claim: &ClaimedDatagramListener) -> Result<()> {
    while let Some(datagram) = claim.recv()? {
        let mut answer = format!("{}:", claim.supplied_by().as_str()).into_bytes();
        answer.extend_from_slice(&datagram.data);
        claim.send(&answer, &datagram.peer)?;
    }
    Ok(())
}
