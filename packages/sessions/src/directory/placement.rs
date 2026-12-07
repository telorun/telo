//! Where a new session goes: the ready, undrained target that takes sessions, with
//! the most free slots and admission room for one session's claim, ties broken by
//! id. A session stays where it is placed for life, since its storage is there. No
//! Node twin — the directory is linked by the control plane, which is Rust.

/// What one session is charged against a target's admission.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Claim {
    pub memory_mib: u64,
    pub cpu_millicores: u64,
}

/// What a target has for instances, and what environments are given of it now; sessions are not in `allocated`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Admission {
    pub capacity: Claim,
    pub allocated: Claim,
}

/// Whether a target takes sessions now, as its capability `sessions` says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Takes {
    Yes,
    /// The capability's code and message.
    No {
        code: String,
        message: String,
    },
}

/// A target as placement sees it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub id: String,
    pub name: String,
    pub ready: bool,
    pub drained: bool,
    pub takes: Takes,
    pub max: u64,
    /// Its sessions that run or are starting.
    pub running: u64,
    /// What one session of it claims, as its machine's settings say; `None` claims nothing.
    pub claim: Option<Claim>,
    /// `None` until its agent said.
    pub admission: Option<Admission>,
}

/// Why a target took no session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Skipped {
    NotReady,
    Drained,
    Unavailable { code: String, message: String },
    MaxZero,
    Full { running: u64, max: u64 },
    NoRoom,
}

impl Skipped {
    pub fn describe(&self) -> String {
        match self {
            Self::NotReady => "not ready".to_owned(),
            Self::Drained => "drained".to_owned(),
            Self::Unavailable { code, message } => {
                format!("{code}: {}", message.trim_end_matches('.'))
            }
            Self::MaxZero => "max 0".to_owned(),
            Self::Full { running, max } => format!("{running} of {max} running"),
            Self::NoRoom => "no room for another session's resources".to_owned(),
        }
    }
}

/// Whether `candidate` takes one more session, and if not why.
pub fn judge(candidate: &Candidate) -> Result<(), Skipped> {
    if let Takes::No { code, message } = &candidate.takes {
        return Err(Skipped::Unavailable {
            code: code.clone(),
            message: message.clone(),
        });
    }
    if candidate.max == 0 {
        return Err(Skipped::MaxZero);
    }
    if !candidate.ready {
        return Err(Skipped::NotReady);
    }
    if candidate.drained {
        return Err(Skipped::Drained);
    }
    if candidate.running >= candidate.max {
        return Err(Skipped::Full {
            running: candidate.running,
            max: candidate.max,
        });
    }
    if !has_room(candidate) {
        return Err(Skipped::NoRoom);
    }
    Ok(())
}

/// Room for one more claim beside the environments and the sessions already charged.
pub fn has_room(candidate: &Candidate) -> bool {
    let Some(claim) = candidate.claim else {
        return true;
    };
    let Some(admission) = candidate.admission else {
        return false;
    };
    let free = |capacity: u64, allocated: u64, each: u64| {
        capacity
            .saturating_sub(allocated)
            .saturating_sub(each.saturating_mul(candidate.running))
            >= each
    };
    free(
        admission.capacity.memory_mib,
        admission.allocated.memory_mib,
        claim.memory_mib,
    ) && free(
        admission.capacity.cpu_millicores,
        admission.allocated.cpu_millicores,
        claim.cpu_millicores,
    )
}

/// The target a new session goes to, or each skipped target's name and why.
pub fn place(candidates: &[Candidate]) -> Result<String, Vec<(String, Skipped)>> {
    let mut skipped = Vec::new();
    let mut best: Option<&Candidate> = None;
    for candidate in candidates {
        match judge(candidate) {
            Err(why) => skipped.push((candidate.name.clone(), why)),
            Ok(()) => {
                let free = |one: &Candidate| one.max - one.running;
                let better = best.is_none_or(|held| {
                    free(candidate) > free(held)
                        || (free(candidate) == free(held) && candidate.id < held.id)
                });
                if better {
                    best = Some(candidate);
                }
            }
        }
    }
    best.map(|chosen| chosen.id.clone()).ok_or(skipped)
}

/// `session_target_missing`'s message: each skipped target and why, then what an admin does.
pub fn missing_message(skipped: &[(String, Skipped)]) -> String {
    if skipped.is_empty() {
        return "No target takes sessions: there is no target. An admin enrolls one, then runs `telo deploy targets update <target> --max-sessions <n>`.".to_owned();
    }
    let named: Vec<String> = skipped
        .iter()
        .map(|(name, why)| format!("{name} ({})", why.describe()))
        .collect();
    format!(
        "No target takes sessions: {}. An admin gives a target a wildcard certificate, or runs `telo deploy targets update <target> --max-sessions <n>`.",
        named.join(", ")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(id: &str, max: u64, running: u64) -> Candidate {
        Candidate {
            id: id.into(),
            name: id.into(),
            ready: true,
            drained: false,
            takes: Takes::Yes,
            max,
            running,
            claim: Some(Claim {
                memory_mib: 1024,
                cpu_millicores: 500,
            }),
            admission: Some(Admission {
                capacity: Claim {
                    memory_mib: 8192,
                    cpu_millicores: 4000,
                },
                allocated: Claim {
                    memory_mib: 2048,
                    cpu_millicores: 1000,
                },
            }),
        }
    }

    #[test]
    fn the_most_free_slots_win_and_a_tie_goes_to_the_lowest_id() {
        assert_eq!(
            place(&[target("b", 4, 1), target("a", 4, 2), target("c", 8, 6)]),
            Ok("b".into())
        );
        assert_eq!(
            place(&[target("b", 4, 1), target("a", 5, 2)]),
            Ok("a".into())
        );
    }

    #[test]
    fn each_skipped_target_is_named_with_why() {
        let unavailable = Candidate {
            takes: Takes::No {
                code: "sessions_unavailable".into(),
                message: "no base domain".into(),
            },
            ..target("local", 4, 0)
        };
        let crowded = Candidate {
            admission: Some(Admission {
                capacity: Claim {
                    memory_mib: 4096,
                    cpu_millicores: 4000,
                },
                allocated: Claim {
                    memory_mib: 3072,
                    cpu_millicores: 0,
                },
            }),
            ..target("eu-2", 4, 1)
        };
        let skipped = place(&[
            unavailable,
            target("lab-2", 0, 0),
            target("eu-1", 4, 4),
            Candidate {
                drained: true,
                ..target("us-1", 4, 0)
            },
            Candidate {
                ready: false,
                ..target("ap-1", 4, 0)
            },
            crowded,
        ])
        .unwrap_err();
        assert_eq!(
            missing_message(&skipped),
            "No target takes sessions: local (sessions_unavailable: no base domain), lab-2 (max 0), eu-1 (4 of 4 running), \
             us-1 (drained), ap-1 (not ready), eu-2 (no room for another session's resources). An admin gives a target a \
             wildcard certificate, or runs `telo deploy targets update <target> --max-sessions <n>`."
        );
    }

    #[test]
    fn a_target_that_claims_nothing_always_has_room() {
        assert!(has_room(&Candidate {
            claim: None,
            admission: None,
            ..target("a", 4, 3)
        }));
        assert!(!has_room(&Candidate {
            admission: None,
            ..target("a", 4, 0)
        }));
    }
}
