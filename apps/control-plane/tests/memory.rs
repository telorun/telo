//! What a hundred agents cost, measured on the built program and printed: a number to look at, and no gate.
//! `cargo test -p telo-control-plane --release --test memory -- --ignored --nocapture`
#![cfg(unix)]

mod support;

use std::future::{poll_fn, Future};
use std::pin::Pin;
use std::task::Poll;
use std::time::Duration;

use support::{enrolled_agent, free_port, Client, Program};
use telo_agent_protocol::fake_agent::{FakeAgent, FakeAgentOptions};

const AGENTS: usize = 100;

fn measured(program: &Program) -> String {
    let status = std::fs::read_to_string(format!("/proc/{}/status", program.id())).unwrap();
    let of = |name: &str| {
        status.lines().find(|line| line.starts_with(name)).unwrap().split_whitespace().nth(1).unwrap().to_owned()
    };
    format!("{} KiB resident, {} KiB of it heap and stacks", of("VmRSS:"), of("RssAnon:"))
}

/// Every agent asks at once, and waits for at most `hold`.
async fn polled(agents: &mut [FakeAgent], hold: Duration) {
    type Asking<'a> = Pin<Box<dyn Future<Output = ()> + 'a>>;
    let asking = |agent| -> Asking<'_> {
        let agent: &mut FakeAgent = agent;
        Box::pin(async move {
            if let Ok(polled) = tokio::time::timeout(hold, agent.poll()).await {
                polled.unwrap();
            }
        })
    };
    let mut asked: Vec<Asking<'_>> = agents.iter_mut().map(asking).collect();
    poll_fn(|context| {
        asked.retain_mut(|one| one.as_mut().poll(context).is_pending());
        if asked.is_empty() {
            Poll::Ready(())
        } else {
            Poll::Pending
        }
    })
    .await;
}

#[tokio::test]
#[ignore = "a measurement, and no check"]
async fn a_hundred_agents_wait() {
    let port = free_port();
    let address = format!("http://localhost:{port}");
    let mut program = Program::start(&address, port, Vec::new());
    program.ready().await;
    let token = program.command(&["tokens", "create", "--name", "ops", "--role", "admin"]);
    let admin = Client::of(&address).with_token(token.trim());
    admin.get("projects").await.ok();
    println!("idle: {}", measured(&program));
    let mut agents = Vec::new();
    for at in 0..AGENTS {
        agents.push(enrolled_agent(&admin, &format!("machine-{at}"), FakeAgentOptions::default()).await);
    }
    for agent in &mut agents {
        agent.poll().await.unwrap();
        agent.report().await.unwrap();
    }
    println!("{AGENTS} enrolled and heard from: {}", measured(&program));
    for round in 1..=4 {
        let waiting = tokio::time::sleep(Duration::from_secs(10));
        let polls = polled(&mut agents, Duration::from_secs(12));
        tokio::pin!(polls);
        tokio::select! {
            () = &mut polls => panic!("the polls ended"),
            () = waiting => println!("{AGENTS} held polls, round {round}: {}", measured(&program)),
        }
        polls.await;
    }
    for agent in &mut agents {
        agent.report().await.unwrap();
    }
    println!("after: {}", measured(&program));
}
