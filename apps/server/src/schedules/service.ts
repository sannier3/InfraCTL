import { randomUUID } from "node:crypto";
import { actionParametersSchema, actionRequestSchema, selectorSchema } from "@infra/schemas";
import { ACTION_NAMES, ERROR_CODES, getAction, type ActionName } from "@infra/types";
import type { ScheduleRecord } from "../database/records.js";
import type { Store } from "../database/store.js";
import { AppError } from "../errors.js";
import type { JobService } from "../jobs/service.js";
import { SCHEDULE_TIMEZONE, nextOccurrence, type ScheduleEvery } from "./when.js";

const UNIT_ACTIONS = new Set<ActionName>(["systemd.serviceStatus", "systemd.restart", "journal.service"]);

export type ScheduleInput = {
  name: string;
  enabled?: boolean;
  action: string;
  selector: unknown;
  parameters?: unknown;
  every: string;
  minute: number;
  hour?: number | null;
  weekday?: number | null;
  monthDay?: number | null;
};

export class ScheduleService {
  constructor(
    private readonly store: Store,
    private readonly jobs: JobService,
  ) {}

  list(): Promise<ScheduleRecord[]> {
    return this.store.listSchedules();
  }

  async create(input: ScheduleInput, now: Date): Promise<ScheduleRecord> {
    const draft = normalize(input);
    const schedule: ScheduleRecord = {
      id: randomUUID(),
      ...draft,
      timezone: SCHEDULE_TIMEZONE,
      nextRunAt: nextOccurrence({ ...draft, timezone: SCHEDULE_TIMEZONE }, now),
      lastRunAt: null,
      lastJobId: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.store.insertSchedule(schedule);
    return schedule;
  }

  async update(id: string, input: Partial<ScheduleInput>, now: Date): Promise<ScheduleRecord> {
    const current = await this.store.findSchedule(id);
    if (!current) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, "programme introuvable");
    }
    const draft = normalize({
      name: input.name ?? current.name,
      enabled: input.enabled ?? current.enabled,
      action: input.action ?? current.action,
      selector: input.selector ?? current.selector,
      parameters: input.parameters === undefined ? current.parameters : input.parameters,
      every: input.every ?? current.every,
      minute: input.minute ?? current.minute,
      hour: input.hour === undefined ? current.hour : input.hour,
      weekday: input.weekday === undefined ? current.weekday : input.weekday,
      monthDay: input.monthDay === undefined ? current.monthDay : input.monthDay,
    });
    const clockChanged =
      draft.every !== current.every ||
      draft.minute !== current.minute ||
      draft.hour !== current.hour ||
      draft.weekday !== current.weekday ||
      draft.monthDay !== current.monthDay;
    const schedule: ScheduleRecord = {
      ...current,
      ...draft,
      timezone: SCHEDULE_TIMEZONE,
      nextRunAt: clockChanged ? nextOccurrence({ ...draft, timezone: SCHEDULE_TIMEZONE }, now) : current.nextRunAt,
      updatedAt: now,
    };
    await this.store.saveSchedule(schedule);
    return schedule;
  }

  async remove(id: string): Promise<void> {
    const current = await this.store.findSchedule(id);
    if (!current) {
      throw new AppError(404, ERROR_CODES.NOT_FOUND, "programme introuvable");
    }
    await this.store.deleteSchedule(id);
  }

  async fireDue(now: Date): Promise<void> {
    const due = await this.store.listDueSchedules(now);
    for (const schedule of due) {
      const advanced: ScheduleRecord = {
        ...schedule,
        nextRunAt: nextOccurrence(schedule, now),
        lastRunAt: now,
        lastError: null,
        updatedAt: now,
      };
      await this.store.saveSchedule(advanced);
      try {
        const request = actionRequestSchema.parse({
          action: schedule.action,
          requestedBy: "programme",
          selector: schedule.selector,
          ...(schedule.parameters ? { parameters: schedule.parameters } : {}),
        });
        const job = await this.jobs.create({ kind: "admin" }, request, now);
        await this.store.saveSchedule({ ...advanced, lastJobId: job.id, updatedAt: now });
      } catch (error) {
        const message = error instanceof Error ? error.message : "lancement impossible";
        await this.store.saveSchedule({ ...advanced, lastError: message.slice(0, 500), updatedAt: now });
      }
    }
  }
}

function normalize(input: ScheduleInput): Omit<ScheduleRecord, "id" | "timezone" | "nextRunAt" | "lastRunAt" | "lastJobId" | "lastError" | "createdAt" | "updatedAt"> {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 128) {
    throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, "indiquer un nom de programme");
  }
  if (!isActionName(input.action) || !getAction(input.action).enabled) {
    throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, "action inconnue");
  }
  const selector = selectorSchema.safeParse(input.selector);
  if (!selector.success) {
    throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, "cible invalide");
  }
  const parameters = readParameters(input.action, input.parameters);
  const every = readEvery(input.every);
  if (!Number.isInteger(input.minute) || input.minute < 0 || input.minute > 59) {
    throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, "la minute doit être comprise entre 0 et 59");
  }
  const hour = every === "HOUR" ? null : readHour(input.hour);
  const weekday = every === "WEEK" ? readWeekday(input.weekday) : null;
  const monthDay = every === "MONTH" ? readMonthDay(input.monthDay) : null;
  return {
    name,
    enabled: input.enabled !== false,
    action: input.action,
    selector: selector.data,
    parameters,
    every,
    minute: input.minute,
    hour,
    weekday,
    monthDay,
  };
}

function readParameters(action: ActionName, value: unknown): ScheduleRecord["parameters"] {
  if (value == null) {
    if (UNIT_ACTIONS.has(action)) {
      throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, "indiquer l'unité systemd");
    }
    return null;
  }
  const parsed = actionParametersSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, "paramètres invalides");
  }
  if (UNIT_ACTIONS.has(action) && !parsed.data.unit) {
    throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, "indiquer l'unité systemd");
  }
  return parsed.data;
}

function readEvery(value: string): ScheduleEvery {
  if (value === "HOUR" || value === "DAY" || value === "WEEK" || value === "MONTH") {
    return value;
  }
  throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, "rythme inconnu");
}

function readHour(value: number | null | undefined): number {
  if (value == null || !Number.isInteger(value) || value < 0 || value > 23) {
    throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, "l'heure doit être comprise entre 0 et 23");
  }
  return value;
}

function readWeekday(value: number | null | undefined): number {
  if (value == null || !Number.isInteger(value) || value < 1 || value > 7) {
    throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, "choisir un jour de la semaine");
  }
  return value;
}

function readMonthDay(value: number | null | undefined): number {
  if (value == null || !Number.isInteger(value) || value < 1 || value > 28) {
    throw new AppError(422, ERROR_CODES.VALIDATION_ERROR, "le jour du mois doit être compris entre 1 et 28");
  }
  return value;
}

function isActionName(value: string): value is ActionName {
  return (ACTION_NAMES as readonly string[]).includes(value);
}
