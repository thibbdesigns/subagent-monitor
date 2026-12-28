# Subagent Monitor

A Claude Code mod that shows every subagent in a sidebar, each with its own animated pixel crab. You see what each agent is doing, which one needs you, and what it all costs, and you can message, redirect or stop an agent without leaving the sidebar.

There is nothing to set up. The pane opens by itself the first time Claude hands work to a subagent; `/subagents` opens it at any time.

## What you see

- **A summary on top:** estimated cost, agent time and tokens for the whole session, and how many agents need you, are working, failed or are done. Clearing finished agents keeps what they used in the totals.
- **Working agents:** a crab and a bar in the agent's own color, what it is doing in plain words ("Searching for login"), roughly how far along it is, and its type, model, time, tokens and cost.
- **Agents that need you come first,** in a highlighted card:
  - **Needs your OK:** the agent is waiting on a permission prompt. Answer it in the chat.
  - **It may be stuck:** the agent has started and finished nothing for three minutes.
- **Finished agents** turn grey and hold still, and their card opens with what they reported. The crab smiles if the agent finished and closes its eyes if it failed or was stopped. The newest three show, with the rest one press away.

## Stepping in

**Step in** on a working agent's card gives you:

- **A message box.** The agent reads your message at its next step, or wakes up for it if it finishes first. Enter sends, Shift+Enter starts a new line, the box grows as you type, and an unsent draft is kept.
- **Model:** moves the agent to another model (Opus 5.6, Sonnet 5.6, Haiku 5.5 or Fable 5.2) from its next request. Until then the card shows both, such as "Haiku 5.5 → Sonnet 5.6".
- **Ask it to wrap up:** one press asks the agent to finish its step and report what it has.
- **Stop:** ends the agent, after you confirm.

**Follow up** on a finished agent's card sends it another message. That wakes the agent with its whole conversation still in mind, so it uses tokens again.

**View** opens the agent's conversation, with the same controls under it:

- its task, what it wrote, each tool it used and whether the tool worked, and its report
- your messages as bubbles, marked Sent, then Seen once the agent has read them
- the newest 40 messages, with **Show earlier** for the rest

View follows new messages. Scroll up to read and it holds still; **↓ Jump to latest**, at the top of View and in the row above the prompt, takes you back.

If you close the pane, a 🦀 row above the prompt says how the agents are doing and opens it again.

In the mobile app you get View, **Ask it to wrap up** and **Stop**. The message box, Follow up and the model picker are left out, because not every version of the app can draw them.

## Install

At the prompt of a terminal session:

```
/plugin install subagent-monitor --marketplace thibbdesigns/subagent-monitor
```

From a shell:

```bash
claude plugin install subagent-monitor --marketplace thibbdesigns/subagent-monitor
```

In the desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `thibbdesigns/subagent-monitor`, then **Add plugin**.

Source: https://github.com/thibbdesigns/subagent-monitor

## Good to know

- **Progress is an estimate.** Agents don't report how far along they are. The bar compares the steps an agent has taken with how many steps agents of the same type have needed before, and stays at 95% or below until the agent finishes.
- **Cost is an estimate.** It multiplies each model request's tokens by that model's Anthropic API list price as of December 2026, with cache reads and writes priced separately. Your real billing may differ. The prices are in `hooks/pricing.ts`.
- **Tokens are the size of an agent's latest request,** the same figure Claude Code reports for it.
- **Picking an unavailable model will fail the agent.** If you choose a model your account can't use, that agent's next request fails.
- **The monitor itself uses no tokens.** It never calls a model. Only what you ask of an agent does.

## Developing

- `hooks/register.tsx`: what the mod listens to
- `hooks/agents.ts`: what it keeps about each agent, and everything a button does
- `hooks/pane.tsx`: the sidebar
- `hooks/art.ts`: the crabs, and the terminal's bar
- `hooks/words.ts`: tool calls, times and counts in plain words
- `hooks/pricing.ts`: the price table and the model picker's choices
- `types/index.d.ts`: the shape of what it keeps

Run the checks:

```bash
claude plugin validate .
```

```bash
claude plugin test .
```

## License

MIT
