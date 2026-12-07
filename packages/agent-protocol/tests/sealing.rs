//! Sealed inputs. The RFC's own vectors are beside the code, which nothing outside reaches.

use telo_agent_protocol::*;
use telorun_deploy_protocol::{decode_base64url, encode_base64url};

const FOR: SealedFor<'_> =
    SealedFor { target_id: "tgt_aaaaaaaaaa", environment_id: "env_aaaaaaaaaa", deployment_id: "dpl_aaaaaaaaaa" };

fn inputs() -> Inputs {
    let input = |value: &str, secret| Input { value: value.into(), secret };
    Inputs {
        values: [("STRIPE_KEY", input("sk_live_żółć", true)), ("REGION", input("eu", false))]
            .map(|(name, input)| (name.to_owned(), input))
            .into(),
    }
}

#[test]
fn inputs_open_with_the_agents_key_for_the_place_they_were_sealed_for() {
    let pair = SealingKeyPair::generate().unwrap();
    let key = pair.sealing_key();
    let envelope = seal_inputs(&key, &FOR, &inputs()).unwrap();
    // The key is stored on the machine and loaded again.
    let loaded = SealingKeyPair::from_private_key(&pair.private_key().unwrap()).unwrap();
    assert_eq!(loaded.sealing_key(), key);
    assert_eq!(loaded.open_inputs(&FOR, &envelope), Ok(inputs()));
    assert_ne!(seal_inputs(&key, &FOR, &inputs()).unwrap(), envelope);
    assert!(!format!("{pair:?}").contains(&pair.private_key().unwrap()));

    for elsewhere in [
        SealedFor { target_id: "tgt_bbbbbbbbbb", ..FOR },
        SealedFor { environment_id: "env_bbbbbbbbbb", ..FOR },
        SealedFor { deployment_id: "dpl_bbbbbbbbbb", ..FOR },
    ] {
        assert!(pair.open_inputs(&elsewhere, &envelope).is_err());
    }
    assert!(SealingKeyPair::generate().unwrap().open_inputs(&FOR, &envelope).is_err());
    let mut altered = decode_base64url(&envelope.ciphertext).unwrap();
    altered[0] ^= 1;
    let altered = SealedInputs { ciphertext: encode_base64url(&altered), ..envelope.clone() };
    assert!(pair.open_inputs(&FOR, &altered).is_err());
    for cut_short in ["", "AAAA", "!"] {
        let cut_short = SealedInputs { ciphertext: cut_short.into(), ..envelope.clone() };
        assert!(pair.open_inputs(&FOR, &cut_short).is_err());
    }
}

/// Every u-coordinate of small order, non-canonical spellings included.
const SMALL_ORDER: [&str; 7] = [
    "0000000000000000000000000000000000000000000000000000000000000000",
    "0100000000000000000000000000000000000000000000000000000000000000",
    "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800",
    "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157",
    "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
];

#[test]
fn a_point_of_small_order_is_refused_as_a_key_and_as_an_encapsulation() {
    let pair = SealingKeyPair::generate().unwrap();
    let envelope = seal_inputs(&pair.sealing_key(), &FOR, &inputs()).unwrap();
    for point in SMALL_ORDER {
        let bytes: Vec<u8> =
            (0..point.len()).step_by(2).map(|at| u8::from_str_radix(&point[at..at + 2], 16).unwrap()).collect();
        let x = encode_base64url(&bytes);
        let key = SealingKey { x: x.clone(), ..pair.sealing_key() };
        for refused in [
            check_sealing_key(&key).err(),
            seal_inputs(&key, &FOR, &inputs()).err(),
            pair.open_inputs(&FOR, &SealedInputs { enc: x, ..envelope.clone() }).err(),
        ] {
            assert!(refused.expect(point).to_string().contains("small order"), "{point}");
        }
    }
}

#[test]
fn a_key_of_the_right_kind_alone_is_taken_and_nothing_is_quoted() {
    let pair = SealingKeyPair::generate().unwrap();
    let key = pair.sealing_key();
    assert_eq!(check_sealing_key(&key), Ok(()));
    for x in ["AAAA", "!", ""] {
        let refused = check_sealing_key(&SealingKey { x: x.into(), ..key.clone() }).unwrap_err().to_string();
        assert!(refused.contains("32 bytes") || refused.contains("base64url"), "{refused}");
    }
    assert!(SealingKeyPair::from_private_key("AAAA").is_err());
    let mut unnamed = inputs();
    unnamed.values.insert("not a name".into(), Input { value: "sk_live".into(), secret: true });
    let refused = seal_inputs(&key, &FOR, &unnamed).unwrap_err().to_string();
    assert!(!refused.contains("sk_live"), "{refused}");
}

#[test]
fn what_an_agent_holds_opens_with_the_control_planes_key_as_held_alone() {
    let control_plane = SealingKeyPair::generate().unwrap();
    let held_for =
        HeldFor { target_id: FOR.target_id, environment_id: FOR.environment_id, deployment_id: FOR.deployment_id };
    let envelope = seal_held_inputs(&control_plane.sealing_key(), &held_for, &inputs()).unwrap();
    assert_eq!(control_plane.open_held_inputs(&held_for, &envelope), Ok(inputs()));
    // Sent back to the agent's direction, it opens nowhere.
    assert!(control_plane.open_inputs(&FOR, &envelope).is_err());
    let to_agent = seal_inputs(&control_plane.sealing_key(), &FOR, &inputs()).unwrap();
    assert!(control_plane.open_held_inputs(&held_for, &to_agent).is_err());
    assert!(control_plane
        .open_held_inputs(&HeldFor { deployment_id: "dpl_bbbbbbbbbb", ..held_for }, &envelope)
        .is_err());
}

#[test]
fn a_sessions_values_open_for_the_run_or_agent_they_were_sealed_for_alone() {
    let pair = SealingKeyPair::generate().unwrap();
    let run = SessionSealedFor::run("tgt_aaaaaaaaaa", "k3x9q2", "run_1");
    let envelope = seal_session_inputs(&pair.sealing_key(), &run, &inputs()).unwrap();
    assert_eq!(pair.open_session_inputs(&run, &envelope), Ok(inputs()));
    for elsewhere in [
        SessionSealedFor::run("tgt_bbbbbbbbbb", "k3x9q2", "run_1"),
        SessionSealedFor::run("tgt_aaaaaaaaaa", "m7p2w4", "run_1"),
        SessionSealedFor::run("tgt_aaaaaaaaaa", "k3x9q2", "run_2"),
        SessionSealedFor::agent("tgt_aaaaaaaaaa", "k3x9q2"),
    ] {
        assert!(pair.open_session_inputs(&elsewhere, &envelope).is_err());
    }
    // Never an environment's either.
    assert!(pair.open_inputs(&FOR, &envelope).is_err());
}
