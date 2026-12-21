import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { LiteError, json, object, readLocalUser, readSession, requiredText, type JsonObject, type Session } from "@pinni/core";
import { formatText } from "./text.js";
import { git } from "./git.js";

export interface Runtime { root: string; session?: string; nativeId?: string; actor?: string; platform: string; readOnly: boolean }

export function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

export function runtime(command: Command): Runtime {
  const options = command.optsWithGlobals();
  return { root: path.resolve(String(options.root ?? process.cwd())), session: options.session ?? process.env.PINNI_SESSION, nativeId: options.nativeSession, actor: options.actor, platform: String(options.platform ?? "generic"), readOnly: options.readOnly === true || process.env.PINNI_READ_ONLY === "1" };
}

export function writable(env: Runtime): void {
  if (env.readOnly) throw new LiteError("READ_ONLY", "Native plan/read-only mode forbids persistence and Git writes");
}

export function session(env: Runtime): Session {
  return readSession(env.root, requiredText(env.session, "--session or PINNI_SESSION"));
}

export function actor(env: Runtime): string {
  return env.actor ?? (env.session !== undefined ? session(env).actor.human : defaultUser(env.root));
}

export function defaultUser(root: string, directory?: string): string {
  const registered = readLocalUser(root, directory);
  if (registered !== undefined) return registered;
  try { return requiredText(git(root, ["config", "user.name"]), "Git user.name").trim(); }
  catch { throw new LiteError("USER_REQUIRED", "Set a user with pinni init -u <name> or configure git config user.name"); }
}

export function inputFile(file: string): JsonObject {
  return object(JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")));
}

export function optionalText(file: unknown): string | undefined {
  return typeof file === "string" ? fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "") : undefined;
}

export function output(value: unknown, text = false): void {
  const data = value && typeof value === "object" && !Array.isArray(value) ? object(value) : { result: value };
  const hook = "hookSpecificOutput" in data || "additional_context" in data;
  if (text && !hook) process.stdout.write(formatText(data).trimEnd() + "\n");
  else process.stdout.write(json(hook ? data : { schemaVersion: 1, ...data }));
}

export function wrap(command: Command, action: () => unknown): void {
  output(action(), command.optsWithGlobals().text);
}
