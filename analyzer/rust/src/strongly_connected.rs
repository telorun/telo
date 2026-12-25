//! Tarjan's algorithm. Mirrors `../../nodejs/src/strongly-connected.ts`, on the heap where Node's
//! recurses.

/// The component index of each node of `adjacency`. A component is numbered after every other
/// component its nodes lead to.
pub fn strongly_connected(adjacency: &[Vec<usize>]) -> Vec<usize> {
    const UNSEEN: usize = usize::MAX;
    let mut index = vec![UNSEEN; adjacency.len()];
    let mut low = vec![0; adjacency.len()];
    let mut on_stack = vec![false; adjacency.len()];
    let mut component = vec![UNSEEN; adjacency.len()];
    let (mut stack, mut next, mut count) = (Vec::new(), 0, 0);
    for start in 0..adjacency.len() {
        if index[start] != UNSEEN {
            continue;
        }
        // Each frame is a node and how many of its targets were read.
        let mut frames = vec![(start, 0)];
        while let Some((node, read)) = frames.pop() {
            if read == 0 {
                index[node] = next;
                low[node] = next;
                next += 1;
                stack.push(node);
                on_stack[node] = true;
            } else {
                // Back from the target read last, whichever way it was read.
                let target = adjacency[node][read - 1];
                if on_stack[target] {
                    low[node] = low[node].min(low[target]);
                }
            }
            if let Some(&target) = adjacency[node].get(read) {
                frames.push((node, read + 1));
                if index[target] == UNSEEN {
                    frames.push((target, 0));
                }
                continue;
            }
            if low[node] == index[node] {
                while let Some(member) = stack.pop() {
                    on_stack[member] = false;
                    component[member] = count;
                    if member == node {
                        break;
                    }
                }
                count += 1;
            }
        }
    }
    component
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A chain into a cycle of two, one of whose members leads out to a node of its own.
    #[test]
    fn numbers_a_component_after_every_one_it_leads_to() {
        let component = strongly_connected(&[vec![1], vec![2], vec![1, 3], vec![], vec![0]]);
        assert_eq!(component, [2, 1, 1, 0, 3]);
    }
}
