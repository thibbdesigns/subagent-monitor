import type { Register } from 'claude-code'

import type { AgentRunStatus } from '../types'
import {
  addAgent,
  ended,
  expectedSteps,
  findAgent,
  followView,
  isPaneShown,
  jumpToLatest,
  notePane,
  noteScroll,
  offerPane,
  patch,
  readAll,
  reconcile,
  recordRun,
  reopenPane,
  syncTicker,
  woken,
} from './agents'
import { drawPane } from './pane'
import { costOf, costOfUsage } from './pricing'
import { clip, describeTool, plural } from './words'

// As in agents.ts; spelled here too so `claude plugin validate` can list what the hooks match.
const PANE = 'subagent-monitor'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'subagents',
      description: 'Show the subagent monitor pane',
    })
    await notePane($, (await $.ui.panes()).some(pane => pane.id === PANE))
    await reconcile($)
    await syncTicker($)

    return next(e)
  })

  on('command.run', { command: 'subagents' }, async $ => {
    await reopenPane($)

    return { text: 'Subagent monitor opened.' }
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)
    // Another mod may have kept it open.
    if (closed?.deny !== undefined) return closed
    await notePane($, false, e.origin.kind === 'person')

    return closed
  })

  // The person scrolling up in View stops the following; back at the end, it resumes.
  on('ui.scroll', { requestId: PANE }, async ($, e, next) => {
    const result = await next(e)
    if (e.origin.kind === 'person') await noteScroll($, e.offset >= e.contentRows - e.bodyRows - 1)
    return result
  })

  on('agent.spawn', async ($, e, next) => {
    // Read first: a quick agent can end before its spawn settles here.
    const endsBefore = (await findAgent($, e.resume?.agentId))?.ends ?? 0
    const result = await next(e)
    if (result.deny !== undefined || !result.agentId) return result

    const expected = await expectedSteps($, e.subagentType)
    const at = await $.clock.now()
    await addAgent($, result.agentId, row => {
      const named = {
        ...row,
        description: e.description || row.description,
        type: e.subagentType,
        model: row.model || result.model,
        parentId: e.parentAgentId ?? row.parentId,
        expectedSteps: expected,
      }
      return (row.ends ?? 0) > endsBefore ? named : woken(named, at)
    })
    void offerPane($)
    await syncTicker($)

    return result
  }).catch(($, e, next) => next(e))

  // An agent woken by a message starts a turn of its own, whoever woke it.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) return next(e)

    const at = await $.clock.now()
    await patch($, e.agentId, row => woken(row, at))
    await syncTicker($)

    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const id = e.agentId
    if (id === undefined) return yield* next(e)

    // A model picked in the pane takes over from the agent's next request.
    const picked = (await findAgent($, id))?.modelOverride
    const asked = picked && !e.model.includes(picked) ? { ...e, model: picked } : e
    const began = await $.clock.now()
    // This request carries every note sent so far: they count as seen.
    await patch($, id, row => ({
      ...woken(row, began),
      activeAt: began,
      notes: row.notes?.map(note => (note.isSeen ? note : { ...note, isSeen: true })),
    }))
    const result = yield* next(asked)
    const usage = result.usage
    const answeredBy = usage?.model ?? asked.model
    const at = await $.clock.now()
    await patch($, id, row => ({
      ...row,
      steps: row.steps + 1,
      runSteps: (row.runSteps ?? row.steps) + 1,
      model: answeredBy,
      cost: costOf(row) + (usage ? costOfUsage(answeredBy, usage) : 0),
      inputTokens: (row.inputTokens ?? 0) + (usage?.input_tokens ?? 0),
      cacheReadTokens: (row.cacheReadTokens ?? 0) + (usage?.cache_read_input_tokens ?? 0),
      cacheWriteTokens: (row.cacheWriteTokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0),
      outputTokens: (row.outputTokens ?? 0) + (usage?.output_tokens ?? 0),
      contextTokens: usage
        ? usage.input_tokens +
          usage.cache_read_input_tokens +
          usage.cache_creation_input_tokens +
          usage.output_tokens
        : row.contextTokens,
      activity: result.toolUses.length === 0 && result.answer ? 'Writing its report' : row.activity,
      activeAt: at,
    }))
    await followView($, id)

    return result
  })

  on('tool.call', async ($, e, next) => {
    const id = e.agentId
    if (id === undefined) return next(e)

    const doing = describeTool(e.tool, e as unknown as Record<string, unknown>)
    const began = await $.clock.now()
    await patch($, id, row => ({
      ...row,
      toolCalls: row.toolCalls + 1,
      activity: doing,
      activeAt: began,
    }))
    await followView($, id)
    const ran = await next(e)
    const at = await $.clock.now()
    await patch($, id, row => ({
      ...row,
      activeAt: at,
      // Settled, so the prompt for this call, if there was one, is answered.
      needs: row.needs === doing ? undefined : row.needs,
    }))

    return ran
  }).catch(($, e, next) => next(e))

  // Raised when a prompt opens for the person to answer, by a subagent's call too.
  on('classic.PermissionRequest', async ($, e, next) => {
    const id = e.agent_id
    if (id === undefined) return next(e)

    const needs = describeTool(e.tool_name, (e.tool_input ?? {}) as Record<string, unknown>)
    await patch($, id, row => ({ ...row, needs }))

    return next(e)
  }).catch(($, e, next) => next(e))

  // Allowed, the call runs: the agent no longer waits on the person.
  on('tool.run', async ($, e, next) => {
    const id = e.agentId
    if (id === undefined || (await findAgent($, id))?.needs === undefined) return next(e)

    const doing = describeTool(e.tool, e as unknown as Record<string, unknown>)
    await patch($, id, row => (row.needs === doing ? { ...row, needs: undefined } : row))

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const id = e.agentId
    if (id === undefined) return next(e)

    const at = await $.clock.now()
    const status: AgentRunStatus =
      e.reason === 'answer' ? 'done' : e.reason === 'aborted' ? 'stopped' : 'failed'
    const result =
      e.reason === 'answer'
        ? e.answer
        : e.reason === 'aborted'
          ? ''
          : e.reason === 'refusal'
            ? (e.refusal.explanation ?? 'The model declined to go on.')
            : 'An API error ended it.'
    await patch($, id, row => ended(row, status, at, result))
    await followView($, id)
    const row = await findAgent($, id)
    if (row && status === 'done' && (row.runSteps ?? 0) > 0) {
      await recordRun($, row.type, row.runSteps ?? 0)
    }
    if (row && status === 'failed') $.ui.toast(`${clip(row.description, 30)} failed: ${clip(result, 80)}`)
    await syncTicker($)

    return next(e)
  })

  // While the pane is closed or behind another tab, a slim crab row above the
  // prompt says how the agents are doing and opens it again. While the person
  // reads further up in View, it holds the way back down, always in sight.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { list, viewed, isFollowing } = await readAll($)
    if (e.props.hasSurvey || list.length === 0) return next(e)
    const isShown = await isPaneShown($)
    const viewing = isShown && !isFollowing ? list.find(row => row.id === viewed) : undefined
    if (isShown && !viewing) return next(e)

    const { Box, Text, Button } = $.ui.resolve(e)
    // What other mods draw in the band, kept beside ours so their buttons
    // stay on screen too.
    const rest = await next(e)
    const working = list.filter(row => row.status === 'running').length
    const needy = list.filter(row => row.needs !== undefined).length
    const label = viewing
      ? `Reading ${clip(viewing.description, 30)}`
      : needy > 0
        ? `${plural(needy, 'agent')} ${needy === 1 ? 'needs' : 'need'} you`
        : working > 0
          ? `${plural(working, 'agent')} working`
          : `${plural(list.length, 'agent')} finished`

    return (
      <Box flexDirection="row" gap="sm" alignItems="center">
        <Box flexDirection="row" gap="sm" alignItems="center" flexGrow={1}>
          <Text>🦀</Text>
          <Text color={needy > 0 && !viewing ? 'warning' : undefined} dimColor={needy === 0 || viewing !== undefined}>
            {label}
          </Text>
          {viewing ? (
            <Button key="band-jump-latest" label="↓ Jump to latest" onPress={() => jumpToLatest($)} />
          ) : (
            <Button key="open-subagents" label="Open" onPress={() => reopenPane($)} />
          )}
        </Box>
        {rest}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) => drawPane($, e))
}
