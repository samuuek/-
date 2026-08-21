import { z } from "zod";

export const ANALYSIS_SCHEMA_VERSION = 1 as const;

const sourceTextSchema = z.object({
  mode: z.enum(["caption", "asr", "metadata-only"]),
  text: z.string().min(1).nullable(),
}).strict();

const structureSectionSchema = z.object({
  section: z.string(),
  purpose: z.string(),
  evidence: z.string().nullable(),
}).strict();

const aiAnalysisShape = {
  summary: z.string().min(1),
  audience: z.array(z.string()),
  contentType: z.string().min(1),
  hook: z.string().nullable(),
  structure: z.array(structureSectionSchema),
  emotions: z.array(z.string()),
  painPoints: z.array(z.string()),
  benefits: z.array(z.string()),
  callToAction: z.string().nullable(),
  script: z.string().nullable(),
  viralFactors: z.array(z.string()),
  reusableFormula: z.string().min(1),
};

export const aiAnalysisSchema = z.object(aiAnalysisShape).strict();

const requiredAiAnalysisFields = [
  "summary", "audience", "contentType", "hook", "structure", "emotions",
  "painPoints", "benefits", "callToAction", "script", "viralFactors", "reusableFormula",
] as const;

const nonEmptyStringJsonSchema = { type: "string", minLength: 1 } as const;
const nullableStringJsonSchema = { type: ["string", "null"] } as const;
const stringArrayJsonSchema = { type: "array", items: { type: "string" } } as const;

export const aiAnalysisJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: requiredAiAnalysisFields,
  properties: {
    summary: nonEmptyStringJsonSchema,
    audience: stringArrayJsonSchema,
    contentType: nonEmptyStringJsonSchema,
    hook: nullableStringJsonSchema,
    structure: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["section", "purpose", "evidence"],
        properties: {
          section: { type: "string" },
          purpose: { type: "string" },
          evidence: nullableStringJsonSchema,
        },
      },
    },
    emotions: stringArrayJsonSchema,
    painPoints: stringArrayJsonSchema,
    benefits: stringArrayJsonSchema,
    callToAction: nullableStringJsonSchema,
    script: nullableStringJsonSchema,
    viralFactors: stringArrayJsonSchema,
    reusableFormula: nonEmptyStringJsonSchema,
  },
} as const;

export const videoAnalysisSchema = z.object({
  completeness: z.enum(["full", "basic"]),
  sourceText: sourceTextSchema,
  ...aiAnalysisShape,
  warnings: z.array(z.string()),
}).strict().superRefine((analysis, context) => {
  if (analysis.sourceText.mode === "metadata-only") {
    if (analysis.sourceText.text !== null) {
      context.addIssue({ code: "custom", path: ["sourceText", "text"], message: "Metadata-only analysis cannot contain recognized source text" });
    }
    if (analysis.completeness !== "basic") {
      context.addIssue({ code: "custom", path: ["completeness"], message: "Metadata-only analysis must be basic" });
    }
    if (analysis.script !== null) {
      context.addIssue({ code: "custom", path: ["script"], message: "Metadata-only analysis cannot claim an original script" });
    }
    if (!analysis.warnings.includes("full-transcript-unavailable")) {
      context.addIssue({ code: "custom", path: ["warnings"], message: "Metadata-only analysis must disclose the missing transcript" });
    }
  } else {
    if (analysis.sourceText.text === null) {
      context.addIssue({ code: "custom", path: ["sourceText", "text"], message: "Caption and ASR analysis require recognized source text" });
    }
    if (analysis.completeness !== "full") {
      context.addIssue({ code: "custom", path: ["completeness"], message: "Caption and ASR analysis must be full" });
    }
  }
});

export type AnalysisCompleteness = z.infer<typeof videoAnalysisSchema>["completeness"];
export type AnalysisSourceMode = z.infer<typeof sourceTextSchema>["mode"];
export type VideoAnalysis = z.infer<typeof videoAnalysisSchema>;
