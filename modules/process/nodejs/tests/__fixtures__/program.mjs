// program.mjs <behaviour>: what the program does once started, and when it is asked to stop.
const [behaviour] = process.argv.slice(2);
if (behaviour === "fails") {
  console.error("no such account");
  process.exit(3);
}
for (const signal of ["SIGTERM", "SIGBREAK"]) {
  process.on(signal, () => {
    console.log(`asked to stop, ${behaviour}`);
    if (behaviour !== "ignores") process.exit(0);
  });
}
console.log(`started ${process.pid}`);
// One line that never ends, its secret where a reader bounding what it holds would cut it.
if (behaviour === "floods") process.stdout.write("x".repeat(65_530) + process.env.TOKEN + "y".repeat(4_000));
setInterval(() => {}, 1_000_000);
