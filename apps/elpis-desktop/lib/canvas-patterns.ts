/** Shared planning context. The bridge can read these methods without loading the graph builders or renderer. */
export const PATTERN_GUIDES = {
  "split-parts": {
    name: "Split by parts",
    description:
      "Each agent owns one independent part end to end: plans, builds and tests it in its own context. A last agent joins the parts.",
  },
  "sequential": {
    name: "Sequential (prompt chaining)",
    description: "Each agent builds on the last one's work: the base, then the next layer, then the finish.",
  },
  "plan-build": {
    name: "Plan → Build",
    description: "One agent writes the plan as a file; two agents build its two halves side by side.",
  },
  "evaluator-optimizer": {
    name: "Evaluator–optimizer",
    description: "Draft it; its check evaluates the draft; a second agent improves it where the check found it short.",
  },
  "voting": {
    name: "Voting",
    description:
      "Three agents answer the same question on their own, each in a file; a fourth writes the majority answer.",
  },
  "hierarchical": {
    name: "Hierarchical (orchestrator and teams)",
    description:
      "A lead writes the split; two team leads write their area's plan; two workers each build; a last agent joins the areas.",
  },
  "debate": {
    name: "Debate + judge",
    description: "Two agents each write the strongest case for one design; a judge writes the decision, with reasons.",
  },
  "research": {
    name: "Multi-agent research",
    description:
      "A lead writes the research plan; four agents research in parallel, each writing findings; one writes the report; one checks its citations.",
  },
  "deep-research": {
    name: "Deep research",
    description:
      "Scope a brief, a supervisor splits it, three researchers write findings in parallel, one writes the final report.",
  },
} as const;

export const WORKFLOW_GUIDES = {
  transcribe: {
    name: "Transcribe images",
    description: "readers read a page each by vision, side by side, and Elpis joins them into transcription.md",
  },
  translate: {
    name: "Translate",
    description:
      "one agent writes a glossary of names and terms, translators take about 1,500 words each on the best model for that language, and Elpis joins them into translation.md",
  },
  logo: {
    name: "Logo",
    description:
      "one agent draws three directions with the image generation tool and traces each into SVG through SVG Studio",
  },
} as const;
