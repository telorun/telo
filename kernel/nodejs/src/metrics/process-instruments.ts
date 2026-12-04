import { readdir, readFile } from "node:fs/promises";
import type { KernelMeter } from "./kernel-meter.js";

/**
 * The OpenTelemetry process instruments the kernel reports (`kernel/specs/metrics.md`
 * §6), observed at each collection. A value the platform does not expose — the
 * virtual size, the thread and descriptor counts outside Linux — is left out of
 * the batch rather than reported as zero.
 */
export function observeProcess(meter: KernelMeter): void {
  meter.observeRuntime("process.cpu.time", (result) => {
    const usage = process.cpuUsage();
    result.observe(usage.user / 1e6, { "cpu.mode": "user" });
    result.observe(usage.system / 1e6, { "cpu.mode": "system" });
  });
  meter.observeRuntime("process.memory.usage", (result) => {
    result.observe(process.memoryUsage.rss());
  });
  meter.observeRuntime("process.memory.virtual", async (result) => {
    const kilobytes = await procStatusField("VmSize");
    if (kilobytes !== undefined) result.observe(kilobytes * 1024);
  });
  meter.observeRuntime("process.thread.count", async (result) => {
    const threads = await procStatusField("Threads");
    if (threads !== undefined) result.observe(threads);
  });
  meter.observeRuntime("process.open_file_descriptor.count", async (result) => {
    const directory = process.platform === "linux" ? "/proc/self/fd" : process.platform === "darwin" ? "/dev/fd" : undefined;
    if (directory === undefined) return;
    result.observe((await readdir(directory)).length);
  });
  meter.observeRuntime("process.uptime", (result) => {
    result.observe(process.uptime());
  });
}

/** A numeric field of `/proc/self/status` (Linux), or undefined elsewhere. */
async function procStatusField(field: string): Promise<number | undefined> {
  if (process.platform !== "linux") return undefined;
  const status = await readFile("/proc/self/status", "utf8");
  const match = new RegExp(`^${field}:\\s+(\\d+)`, "m").exec(status);
  return match ? Number(match[1]) : undefined;
}
