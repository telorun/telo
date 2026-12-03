// What a schema's patterns may be written with, so JavaScript's engine and Rust's regex-lite answer alike.

const ESCAPES = "dnrt^$\\.*+?()[]{}|/-";

/** Why a pattern is refused; null for one both engines read the same way. */
export function patternRefusal(pattern) {
  let inClass = false;
  for (let at = 0; at < pattern.length; at += 1) {
    const rest = pattern.slice(at);
    const letter = pattern[at];
    if (letter === "\\") {
      const point = /^\\u([0-9a-f]{4})/i.exec(rest)?.[1];
      if (point !== undefined) {
        if (/^d[89a-f]/i.test(point)) return "holds half of a surrogate pair";
        at += 5;
      } else if (pattern[at + 1] !== undefined && ESCAPES.includes(pattern[at + 1])) at += 1;
      else return `holds ${rest.slice(0, 2)}`;
    } else if (inClass) {
      if (letter === "]") inClass = false;
      else if (letter === "[") return "holds a set within a set";
      else if (/^(&&|--|~~)/.test(rest)) return `holds ${rest.slice(0, 2)} in a set`;
    } else if (letter === "[") {
      inClass = true;
      if (pattern[at + 1] === "^") at += 1;
      if (pattern[at + 1] === "]") return "holds an empty set";
    } else if (letter === ".") return "holds . outside a set";
    else if (/^\(\?(?!:)/.test(rest)) return "holds a group that is neither plain nor (?:";
    else if (letter === "{" && !/^\{\d+(,\d*)?\}/.test(rest)) return "holds { that is no count";
  }
  return null;
}
