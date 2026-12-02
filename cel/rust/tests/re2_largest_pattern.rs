//! The largest pattern RE2's size limit accepts — `\pL{1000}` written 1,398 times, ~13 KB of
//! text — compiles to the program Node's does and is searched, within Node's memory.
//!
//! Node's answers, executed (re2js 2.8.7 on Node 24.22): the pattern is accepted with
//! 1,398,002 instructions, one more copy is `expression too large`, and `é` written 5,000
//! times does not match. Node's heap grew by 134 MB to compile it. Here the bound is Node's
//! 134 MB, held against this process's own peak resident memory (`VmHWM`, which Linux keeps;
//! elsewhere that half is not measured). This file holds one test, so nothing else runs in
//! its process.

use telorun_cel::{re2_pattern, Re2Flags};

const NODE_MEGABYTES: u64 = 134;

#[test]
fn compiles_and_searches_the_largest_accepted_pattern_within_nodes_memory() {
    let pattern = "\\pL{1000}".repeat(1398);
    let program = re2_pattern(&pattern, Re2Flags::NONE).expect("accepted");
    assert_eq!(program.instruction_count(), 1_398_002);
    assert_eq!(program.search(&"é".repeat(5000), 0, 1).groups, None);
    assert!(re2_pattern(&"\\pL{1000}".repeat(1399), Re2Flags::NONE).is_err());
    #[cfg(target_os = "linux")]
    {
        let status = std::fs::read_to_string("/proc/self/status").expect("Linux reports the process's status");
        let peak_kilobytes: u64 = status
            .lines()
            .find_map(|line| line.strip_prefix("VmHWM:"))
            .and_then(|value| value.trim().trim_end_matches("kB").trim().parse().ok())
            .expect("the status holds the peak resident size");
        assert!(peak_kilobytes / 1024 <= NODE_MEGABYTES, "peak resident memory {peak_kilobytes} kB");
    }
}
