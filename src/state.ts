import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createLogger } from "./utils.js";
import type { Logger } from "pino";

export type BotState = {
  processedTradeIds?: string[];
  lastSeenAt?: number;
};

export class StateStore {
  private readonly logger: Logger;

  constructor(private readonly path: string) {
    this.logger = createLogger();
  }

  load(): BotState {
    if (!existsSync(this.path)) {
      return {};
    }
    try {
      const raw = readFileSync(this.path, "utf8");
      return JSON.parse(raw) as BotState;
    } catch (err) {
      this.logger.warn({ err, path: this.path }, "Failed to parse state file, starting fresh");
      return {};
    }
  }

  save(state: BotState) {
    writeFileSync(this.path, JSON.stringify(state, null, 2), "utf8");
  }
}
