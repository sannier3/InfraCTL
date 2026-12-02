import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { MachineRecord } from "../src/database/records.js";
import { MemoryStore } from "../src/database/memory-store.js";
import { JobService } from "../src/jobs/service.js";
import { Mutex } from "../src/lock.js";
import { ScheduleService } from "../src/schedules/service.js";
import { nextOccurrence, zonedParts } from "../src/schedules/when.js";

const PARIS = "Europe/Paris";
const clock = {
  every: "DAY" as const,
  minute: 30,
  hour: 7,
  weekday: null,
  monthDay: null,
  timezone: PARIS,
};

describe("prochaine occurrence", () => {
  it("place 7h30 le jour même avant l'heure, le lendemain après", () => {
    const morning = nextOccurrence(clock, new Date("2026-10-24T04:00:00.000Z"));
    expect(zonedParts(morning, PARIS)).toMatchObject({ year: 2026, month: 10, day: 24, hour: 7, minute: 30 });
    const later = nextOccurrence(clock, new Date("2026-10-24T06:00:00.000Z"));
    expect(zonedParts(later, PARIS)).toMatchObject({ year: 2026, month: 10, day: 25, hour: 7, minute: 30 });
  });

  it("répète une heure à la minute choisie", () => {
    const first = nextOccurrence({ ...clock, every: "HOUR", hour: null }, new Date("2026-10-24T05:10:00.000Z"));
    expect(zonedParts(first, PARIS)).toMatchObject({ hour: 7, minute: 30 });
    const second = nextOccurrence({ ...clock, every: "HOUR", hour: null }, new Date("2026-10-24T05:45:00.000Z"));
    expect(zonedParts(second, PARIS)).toMatchObject({ hour: 8, minute: 30 });
  });

  it("attend le lundi et le jour du mois", () => {
    const monday = nextOccurrence({ ...clock, every: "WEEK", weekday: 1 }, new Date("2026-10-24T06:00:00.000Z"));
    expect(zonedParts(monday, PARIS)).toMatchObject({ year: 2026, month: 10, day: 26, hour: 7, minute: 30 });
    const month = nextOccurrence({ ...clock, every: "MONTH", monthDay: 15 }, new Date("2026-10-20T06:00:00.000Z"));
    expect(zonedParts(month, PARIS)).toMatchObject({ year: 2026, month: 11, day: 15, hour: 7, minute: 30 });
  });
});

describe("déclenchement", () => {
  it("crée un travail apt.check une seule fois puis avance", async () => {
    const store = new MemoryStore();
    const now = new Date("2026-10-24T06:00:00.000Z");
    await store.insertMachine(machine(randomUUID()));
    const programs = new ScheduleService(store, jobs(store));
    const created = await programs.create({
      name: "Vérifier APT",
      action: "apt.check",
      selector: { type: "fleet" },
      every: "DAY",
      minute: 30,
      hour: 7,
    }, new Date("2026-10-24T04:00:00.000Z"));
    await programs.fireDue(now);
    await programs.fireDue(now);
    const queued = await store.listJobsByStatuses(["QUEUED"]);
    const parent = queued.find((job) => job.parentId === null);
    expect(queued).toHaveLength(2);
    expect(parent?.action).toBe("apt.check");
    expect(parent?.requestedBy).toBe("programme");
    const saved = await store.findSchedule(created.id);
    expect(saved?.lastJobId).toBe(parent?.id);
    expect(saved?.nextRunAt && saved.nextRunAt.getTime() > now.getTime()).toBe(true);
    expect(saved?.lastError).toBeNull();
  });

  it("note l'erreur et avance quand aucune machine n'existe", async () => {
    const store = new MemoryStore();
    const now = new Date("2026-10-24T06:00:00.000Z");
    const programs = new ScheduleService(store, jobs(store));
    const created = await programs.create({
      name: "Vide",
      action: "apt.check",
      selector: { type: "fleet" },
      every: "HOUR",
      minute: 30,
    }, new Date("2026-10-24T04:00:00.000Z"));
    await programs.fireDue(now);
    const saved = await store.findSchedule(created.id);
    expect(saved?.lastError).toBeTruthy();
    expect(saved?.lastJobId).toBeNull();
    expect(saved?.nextRunAt && saved.nextRunAt.getTime() > now.getTime()).toBe(true);
    expect(await store.listJobsByStatuses(["QUEUED"])).toHaveLength(0);
  });
});

function jobs(store: MemoryStore): JobService {
  return new JobService(store, new Mutex(), {
    global: 20,
    perAgent: 4,
    perProxmoxNode: 4,
    aptPerProxmoxNode: 2,
    perMachineWrite: 1,
    proxmoxHostMaintenancePerCluster: 1,
  }, 30_000, 15_000);
}

function machine(id: string): MachineRecord {
  const now = new Date("2026-10-24T04:00:00.000Z");
  return {
    id,
    hostname: "debian",
    displayName: "debian",
    type: "PHYSICAL",
    status: "RUNNING",
    metricsSource: "LOCAL_AGENT",
    agentId: null,
    lastSeenAt: now,
    lastStateChangeAt: now,
    hiddenAt: null,
    details: null,
    createdAt: now,
    updatedAt: now,
  };
}
