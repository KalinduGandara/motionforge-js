/** `qa.json`: QA report for one video (architecture 7.4). All checks start advisory (R-3). */
import { z } from "zod/v4";
import { header, Sha256 } from "./common.js";

const Value = z.union([z.number(), z.string(), z.boolean(), z.null()]);

export const QaCheckSchema = z.strictObject({
  id: z.string().regex(/^Q-\d{2}/).describe("Check id, e.g. Q-09"),
  name: z.string().min(1),
  value: Value,
  threshold: Value,
  result: z.enum(["pass", "fail", "skip"]),
  mode: z.enum(["advisory", "gating"]),
  code: z.string().optional().describe("Error code when failed, e.g. Q03_BANDING"),
  hint: z.string().optional().describe("What to change to fix it"),
  evidence: z.string().optional().describe("Path to a crop or graph"),
});

export const QaSchema = z
  .strictObject({
    ...header("qa"),
    run_id: z.string().min(1).optional(),
    inputs: z.array(z.strictObject({ file: z.string().min(1), sha256: Sha256 })).min(1),
    checks: z.array(QaCheckSchema),
    summary: z.strictObject({
      gate: z.enum(["pass", "fail", "advisory-only"]),
      failed_gating: z.array(z.string()),
    }),
    calibration: z
      .record(
        z.string(),
        z.strictObject({
          validated: z.boolean(),
          date: z.iso.date().optional(),
          separation: z.string().optional().describe("How well it split good from bad clips"),
        }),
      )
      .default({}),
  })
  .refine(
    (q) => {
      const failed = q.checks.filter((c) => c.mode === "gating" && c.result === "fail").map((c) => c.id);
      return failed.length === q.summary.failed_gating.length && failed.every((id) => q.summary.failed_gating.includes(id));
    },
    { message: "summary.failed_gating must list exactly the failed gating checks", path: ["summary"] },
  );
