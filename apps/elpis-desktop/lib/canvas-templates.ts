import { PATTERN_GUIDES } from "./canvas-patterns.ts";
import { agent, wire, graphOf, chain, fan, withMother } from "./canvas-graph.ts";
import type { Template } from "./canvas-types.ts";
export const ANTHROPIC = "Anthropic, Building effective agents";
/** Anthropic's caution about splitting work by role (claude.com/blog/building-multi-agent-systems-when-and-how-to-use-them). */
export const BY_ROLE =
  "Split by role: Anthropic finds each handoff loses context, so this often does worse than split by parts.";
/* No team asks for "a file in your folder": the run names each agent's report file inside its own folder, and the
 * report is what the next agent reads. An unnamed file went outside the agent's folders in Voting 8 and 11 (1 Nov). */
export const TEMPLATES: [Template, ...Template[]] = [
  // The default: split by parts, as Anthropic advises (context isolation and parallelism, not roles).
  {
    id: "split-parts",
    ...PATTERN_GUIDES["split-parts"],
    group: "Patterns",
    source: "Anthropic, Building multi-agent systems",
    build: () => {
      const parts = [1, 2, 3].map(index =>
        agent(`Part ${index}`, `Own part ${index} end to end: plan it, build it and run its tests.`),
      );
      const join = agent("Join the parts", "Make the parts work together: run the whole suite and fix what fails.", {
        acceptanceCriteria: ["The whole suite passes"],
      });
      return graphOf("Split by parts", [...parts, join], fan(parts, [join]));
    },
  },
  {
    id: "sequential",
    ...PATTERN_GUIDES["sequential"],
    group: "Patterns",
    source: ANTHROPIC,
    build: () => {
      const steps = [
        agent("Step 1: the base", "Build the base the next steps stand on."),
        agent("Step 2: build on it", "Build the next layer on step 1's work."),
        agent("Step 3: finish", "Finish and polish: edge cases, errors, docs."),
      ];
      return graphOf("Sequential", steps, chain(...steps));
    },
  },
  {
    id: "plan-build",
    ...PATTERN_GUIDES["plan-build"],
    group: "Patterns",
    source: ANTHROPIC,
    caution: BY_ROLE,
    build: () => {
      const plan = agent(
        "Write the plan",
        "Find the code involved and write a numbered plan: the files to change and the checks that prove it works. " +
          "Your report is the plan.",
        { acceptanceCriteria: ["The plan names the files and the checks"] },
      );
      const builders = ["first", "second"].map(half =>
        agent(`Build the ${half} half`, `Build the ${half} half of the plan.`),
      );
      return graphOf("Plan → Build", [plan, ...builders], fan([plan], builders));
    },
  },
  {
    id: "evaluator-optimizer",
    ...PATTERN_GUIDES["evaluator-optimizer"],
    group: "Patterns",
    source: ANTHROPIC,
    build: () => {
      const steps = [
        agent("Draft it", "Make the change."),
        agent("Improve it", "Improve the draft wherever its check found it short."),
      ];
      return graphOf("Evaluator–optimizer", steps, chain(...steps));
    },
  },
  {
    id: "voting",
    ...PATTERN_GUIDES["voting"],
    group: "Patterns",
    source: ANTHROPIC,
    build: () => {
      // The report is the answer file: an unnamed "file in your folder" became answer-1.md outside the agent's
      // folders when the planner had also given it a folder named answer-1 (Voting 8 and 11, 1 Nov).
      const voters = [1, 2, 3].map(index =>
        agent(`Answer ${index}`, "Answer the question on your own. Your report is your answer, with its evidence.", {
          acceptanceCriteria: ["The report gives the answer, with evidence"],
        }),
      );
      const tally = agent(
        "Tally the answers",
        "Compare the three answers. Your report is the majority answer, with reasons.",
        { acceptanceCriteria: ["The result names the majority and why"] },
      );
      return graphOf("Voting", [...voters, tally], fan(voters, [tally]));
    },
  },
  {
    id: "hierarchical",
    ...PATTERN_GUIDES["hierarchical"],
    group: "Patterns",
    source: "Anthropic's orchestrator-workers; LangGraph's hierarchical teams",
    build: () => {
      const lead = agent(
        "Lead: split the work",
        "Split the work into areas A and B, with a brief for each team lead. Your report is the split and the briefs.",
        { acceptanceCriteria: ["Each area has a brief"] },
      );
      const teams = ["A", "B"].map(team => ({
        lead: agent(`Team ${team} lead`, `Plan area ${team} for your two workers. Your report is the plan.`, {
          acceptanceCriteria: ["The plan gives each worker a part"],
        }),
        workers: [1, 2].map(index => agent(`Team ${team} worker ${index}`, `Build your part of area ${team}.`)),
      }));
      const join = agent(
        "Join the areas",
        "Make the two areas work together: run the whole suite and fix what fails.",
        { acceptanceCriteria: ["The whole suite passes"] },
      );
      return graphOf(
        "Hierarchical",
        [lead, ...teams.flatMap(team => [team.lead, ...team.workers]), join],
        [
          ...teams.flatMap(team => [
            wire(lead, team.lead),
            ...fan([team.lead], team.workers),
            ...fan(team.workers, [join]),
          ]),
        ],
      );
    },
  },
  {
    id: "debate",
    ...PATTERN_GUIDES["debate"],
    group: "Patterns",
    source: "Multi-agent debate",
    build: () => {
      const sides = ["A", "B"].map(side =>
        agent(`Case for ${side}`, `Write the strongest case for design ${side}. Your report is the case.`, {
          acceptanceCriteria: ["The report makes the case, with evidence"],
        }),
      );
      const judge = agent("Judge", "Weigh both cases and decide. Your report is the decision, with reasons.", {
        acceptanceCriteria: ["The decision picks one design and says why"],
      });
      return graphOf("Debate + judge", [...sides, judge], fan(sides, [judge]));
    },
  },
  {
    id: "research",
    ...PATTERN_GUIDES["research"],
    group: "Research",
    source: "Anthropic, How we built our multi-agent research system",
    build: () => {
      const lead = agent("Lead researcher", "Split the question into four parts, one per researcher. Your report is the four parts.", {
        acceptanceCriteria: ["Four parts, each with its question"],
      });
      const parts = [1, 2, 3, 4].map(index =>
        agent(
          `Research part ${index}`,
          `Research part ${index} of the lead's plan. Your report is the findings, citing every source.`,
          { acceptanceCriteria: ["Every finding cites its source"] },
        ),
      );
      const report = agent("Write the report", "Synthesize the four findings into one report. Your report is that report.", {
        acceptanceCriteria: ["The report covers all four parts"],
      });
      const cite = agent(
        "Check the citations",
        "Check every claim in the report against its cited source and correct the report where they differ.",
        { acceptanceCriteria: ["Every claim matches its source"] },
      );
      return graphOf(
        "Multi-agent research",
        [lead, ...parts, report, cite],
        [...fan([lead], parts), ...fan(parts, [report]), wire(report, cite)],
      );
    },
  },
  {
    id: "deep-research",
    ...PATTERN_GUIDES["deep-research"],
    group: "Research",
    source: "LangGraph, Open Deep Research",
    build: () => {
      const scope = agent(
        "Scope the brief",
        "Write the research brief: the question, what is in and out of scope. Your report is the brief.",
        { acceptanceCriteria: ["The brief states the question and the scope"] },
      );
      const supervisor = agent("Supervisor", "Split the brief into three research topics. Your report is the three topics.", {
        acceptanceCriteria: ["Three topics, each with its question"],
      });
      const researchers = [1, 2, 3].map(index =>
        agent(`Researcher ${index}`, `Research topic ${index}. Your report is the compressed findings, with sources.`, {
          acceptanceCriteria: ["Every finding cites its source"],
        }),
      );
      const report = agent("Final report", "Write the final report from the findings. Your report is that report, with sources.", {
        acceptanceCriteria: ["The report answers the brief, with sources"],
      });
      return graphOf(
        "Deep research",
        [scope, supervisor, ...researchers, report],
        [wire(scope, supervisor), ...fan([supervisor], researchers), ...fan(researchers, [report])],
      );
    },
  },
  {
    id: "blank",
    name: "Blank playground",
    group: "Start",
    source: "",
    description: "Start empty: add agents with Tab or Ctrl+A and wire them yourself.",
    build: () => withMother({ name: "Untitled graph", nodes: [], edges: [] }),
  },
];
/** Pattern commands rewire the current team without replacing its prompts or identities. */
export const PATTERNS = ["Sequential", "Parallel", "Kahn graph waves", "Recursive", "Voting"] as const;
/** The team a pattern number makes on an empty board: the starter of that shape. */
export const PATTERN_TEAMS = ["sequential", "split-parts", "plan-build", "evaluator-optimizer", "voting"] as const;
