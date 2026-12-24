/**
 * Round composer. Text editing, mention chips and Skype emoticons come from
 * RichInput; drafts live in useApp.composerDrafts (mirrored to
 * localStorage), so a half-typed message survives switching rooms, sections
 * or reloading. The room's composer and a thread's (panel/ThreadView.tsx) are the
 * same component: a thread keeps its own draft, replies to its root, offers
 * no poll and sends no typing signal.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { AnimatePresence, motion } from 'framer-motion'
import { api } from '@/api/client'
import { RichInput, type RichInputHandle } from '@/components/RichInput'
import { PollComposer } from '@/components/PollComposer'
import { useT } from '@/lib/i18n'
import { isImeComposing } from '@/lib/keyboard'
import { useApp } from '@/stores/app'
import { useMe } from '@/stores/auth'
import { EMPTY_DRAFT, type ComposerDraft } from '@/stores/composerDrafts'
import { useConversations } from '@/stores/conversations'
import { sendUserMessage, useMessages } from '@/stores/messages'
import { useParticipants } from '@/stores/participants'
import { pictureUrlOf } from '../avatar/picture'
import { haptic } from '../haptics'
import { Avatar } from '../ui/Avatar'
import { IconButton, Kbd, Menu, T_QUICK, useCoarse, useMenu } from '../ui/primitives'
import { IArrowUp, IAt, IClip, IPlus, IPoll, ISmile, IX } from '../ui/icons'
import { ComposerFiles, skipNotice, useComposerFiles } from './ComposerFiles'
import { mentionAt, mentionTrigger, slashAt, slashMatches, withMention, type MentionQuery, type SlashCommand } from './composerText'
import { EmojiPicker } from './EmojiPicker'
import { mentionPicks, pickIndex, pickKey, type MentionPick } from './mentionPicks'
import { WorkingHeads } from './WorkingHeads'

/** Enter sends and Shift+Enter breaks a line, on a phone's Return key too.
 *  A sending key's default is prevented here. */
export function sendsOnEnter(e: KeyboardEvent<Element>): boolean {
  if (isImeComposing(e) || e.key !== 'Enter' || e.shiftKey) return false
  e.preventDefault()
  return true
}

/** Re-ping "typing" at most every 3 s while keys move, and clear it 2 s after
 *  the last keystroke, on send, on a room switch or on unmount. */
function useTypingSignal(convoId: string, text: string, enabled: boolean): () => void {
  const live = useRef<{ convoId: string; at: number } | null>(null)
  const idle = useRef<number | null>(null)
  const finish = useCallback(() => {
    if (idle.current !== null) window.clearTimeout(idle.current)
    idle.current = null
    if (live.current) {
      void api.emitTyping(live.current.convoId, true).catch((e) => console.warn('[typing] emit failed', e))
      live.current = null
    }
  }, [])
  useEffect(() => {
    if (!enabled || !text.trim()) { finish(); return }
    const now = Date.now()
    if (!live.current || live.current.convoId !== convoId) {
      finish()
      void api.emitTyping(convoId, false).catch((e) => console.warn('[typing] emit failed', e))
      live.current = { convoId, at: now }
    } else if (now - live.current.at > 3000) {
      void api.emitTyping(convoId, false).catch((e) => console.warn('[typing] emit failed', e))
      live.current.at = now
    }
    if (idle.current !== null) window.clearTimeout(idle.current)
    idle.current = window.setTimeout(finish, 2000)
  }, [text, convoId, enabled, finish])
  useEffect(() => finish, [finish])
  return finish
}

export function Composer({ convoId, threadRootId = null, phone = false, onSent }: {
  convoId: string
  threadRootId?: string | null
  phone?: boolean
  /** Called after a send, so the transcript can show the message that left. */
  onSent?: () => void
}) {
  const t = useT()
  const coarse = useCoarse()
  const me = useMe()
  const isThread = threadRootId !== null
  const scope = isThread ? `${convoId}::thread::${threadRootId}` : convoId
  const draft = useApp((s) => s.composerDrafts[scope] ?? EMPTY_DRAFT)
  const update = useApp((s) => s.updateComposerDraft)
  const setDraft = useCallback((fn: (d: ComposerDraft) => ComposerDraft) => update(scope, fn), [scope, update])
  const replyingId = useApp((s) => (isThread ? null : s.replyingTo[convoId] ?? null))
  const replying = useMessages((s) => (replyingId ? (s.byConvo[convoId] ?? []).find((m) => m.id === replyingId) : undefined))
  const replyName = useParticipants((s) => (replying ? s.byId[replying.authorId]?.name : undefined))
  const convo = useConversations((s) => s.list.find((c) => c.id === convoId))
  const byId = useParticipants((s) => s.byId)
  const editor = useRef<RichInputHandle>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const files = useComposerFiles(scope)
  // The server sends what is typed in an email room as an email reply, text
  // only (POST /conversations/:id/messages), so an email room offers no attach.
  const canAttach = convo?.kind !== 'email'
  const [mention, setMention] = useState<MentionQuery | null>(null)
  const [hiKey, setHiKey] = useState<string | null>(null)
  const [slash, setSlash] = useState<{ query: string; index: number } | null>(null)
  const listId = useId()
  const outsideLabel = `${listId}-outside`
  const barRef = useRef<HTMLDivElement>(null)
  const [poll, setPoll] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [emoji, setEmoji] = useState(false)
  // Set for the render before a send clears the reply and the files. That
  // render leaves their chips out, so the composer's box is what it will be
  // when onSent measures it: the exit of the chips' row keeps it drawn for
  // 0.15 s, and the transcript would move once more when it goes.
  const [sending, setSending] = useState(false)
  const plus = useMenu()
  const finishTyping = useTypingSignal(convoId, draft.text, !isThread)
  // A file still uploading or one that failed holds the send: the message
  // would otherwise leave without a file the person sees in the box.
  const canSend = (draft.text.trim().length > 0 || files.ready.length > 0) && !files.uploading && !files.failed

  // The editor remounts per scope and hydrates from defaultValue. A room
  // switch closes every overlay, so nothing half-typed follows the person
  // into the next room: a poll left open would post its question there.
  // With a mouse the editor takes the focus; on a phone a caret raises the
  // keyboard uninvited.
  useEffect(() => {
    setMention(null)
    setSlash(null)
    setPoll(false)
    setEmoji(false)
    if (!coarse) requestAnimationFrame(() => editor.current?.focus())
  }, [scope, coarse])

  // Choosing Reply puts the caret in the editor (on a phone, raises the
  // keyboard), but a reply left set from before does not when the room opens.
  const replyOpened = useRef(replyingId)
  useEffect(() => {
    if (!replyingId || replyingId === replyOpened.current) return
    replyOpened.current = replyingId
    requestAnimationFrame(() => editor.current?.focus())
  }, [replyingId])

  const picks = useMemo(
    () => (mention && convo ? mentionPicks(byId, convo, me, mention.query) : []),
    [mention, convo, byId, me],
  )
  const sel = pickIndex(picks, hiKey)
  // A candidate that turns up for a query that matched nobody (a roster
  // update) is pinned like the first one at open: it keeps the highlight
  // through a reorder, and if it leaves, Enter does not send the `@` draft.
  useEffect(() => {
    if (mention && hiKey === null && picks.length > 0) setHiKey(pickKey(picks[0]))
  }, [mention, hiKey, picks])
  // mentionPicks lists the room's members first, so every pick from here on is outside the room.
  const outsideAt = picks.findIndex((pk) => pk.kind === 'p' && pk.outside)
  const commands = slash ? slashMatches(slash.query) : []

  // Keep the highlighted row in view when the arrows reach one the list scrolled past.
  useEffect(() => {
    if (sel >= 0) document.getElementById(`${listId}-${sel}`)?.scrollIntoView({ block: 'nearest' })
  }, [sel, listId])

  // RichInput takes no ARIA props, so point its textbox at the open list and
  // the highlighted option here.
  useEffect(() => {
    const box = barRef.current?.querySelector<HTMLElement>('[role="textbox"]')
    if (!box) return
    box.setAttribute('aria-autocomplete', 'list')
    const active = picks.length > 0 ? sel : commands.length > 0 ? slash?.index ?? -1 : -1
    if (picks.length > 0 || commands.length > 0) box.setAttribute('aria-controls', listId)
    else box.removeAttribute('aria-controls')
    if (active >= 0) box.setAttribute('aria-activedescendant', `${listId}-${active}`)
    else box.removeAttribute('aria-activedescendant')
  }, [picks.length, commands.length, sel, slash?.index, listId, scope])

  const detect = (text: string, caret: number) => {
    const next = mentionAt(text, caret)
    if (!next) setMention(null)
    else if (!mention || mention.start !== next.start || mention.query !== next.query) {
      setMention(next)
      // Pin the highlight to the first candidate itself, so a list that
      // reorders before Enter still inserts the candidate on screen.
      const first = convo ? mentionPicks(byId, convo, me, next.query)[0] : undefined
      setHiKey(first ? pickKey(first) : null)
    }
    const query = isThread ? null : slashAt(text, caret)
    if (query === null) setSlash(null)
    else if (slash?.query !== query) setSlash({ query, index: 0 })
  }

  const insertMention = (pick: MentionPick) => {
    if (!mention) return
    setMention(null)
    editor.current?.setValue(withMention(draft.text, mention, pick.kind === 'all' ? 'all' : pick.p.id))
    requestAnimationFrame(() => editor.current?.focus())
  }

  const openPoll = () => {
    setPoll(true)
    setSlash(null)
    setDraft(() => EMPTY_DRAFT)
    files.clear()
    editor.current?.setValue('')
  }

  const runCommand = (command: SlashCommand) => {
    if (command.id === 'poll') openPoll()
  }

  const send = () => {
    const text = draft.text.trim()
    if (text === '/poll' && !isThread) { openPoll(); return }
    if (!canSend) return
    haptic('sent')
    finishTyping()
    flushSync(() => setSending(true))
    void sendUserMessage(convoId, text, files.ready, isThread ? threadRootId : replyingId)
    setDraft(() => EMPTY_DRAFT)
    files.clear()
    editor.current?.setValue('')
    setMention(null)
    setSlash(null)
    if (!isThread && replyingId) useApp.getState().setReplyingTo(convoId, null)
    setSending(false)
    editor.current?.focus()
    onSent?.()
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(e)) return
    // The picker keeps Enter while its highlighted candidate is gone, even when
    // no candidate is left, so a half-typed `@na` is never sent.
    if (mention && (picks.length > 0 || hiKey !== null)) {
      if (picks.length > 0 && e.key === 'ArrowDown') { e.preventDefault(); setHiKey(pickKey(picks[(sel + 1) % picks.length])); return }
      if (picks.length > 0 && e.key === 'ArrowUp') { e.preventDefault(); setHiKey(pickKey(picks[sel < 0 ? picks.length - 1 : (sel - 1 + picks.length) % picks.length])); return }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); if (sel >= 0) insertMention(picks[sel]); return }
      if (e.key === 'Escape') { e.preventDefault(); setMention(null); return }
    }
    if (slash && commands.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSlash({ ...slash, index: (slash.index + 1) % commands.length }); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSlash({ ...slash, index: (slash.index - 1 + commands.length) % commands.length }); return }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); runCommand(commands[slash.index] ?? commands[0]); return }
      if (e.key === 'Escape') { e.preventDefault(); setSlash(null); return }
    }
    if (sendsOnEnter(e)) {
      send()
      return
    }
    if (e.key === 'Escape' && replyingId && !draft.text.trim()) {
      e.preventDefault()
      useApp.getState().setReplyingTo(convoId, null)
    }
    // A `@` or `/` typed right after a chip can reach the change handler with
    // the caret from before it was inserted, so read the editor again once
    // the key has landed.
    if (e.key === '@' || e.key === '/') {
      requestAnimationFrame(() => {
        const ed = editor.current
        if (ed) detect(ed.getValue(), ed.getCaretOffset())
      })
    }
  }

  const pickRow = (pk: MentionPick, i: number) => (
    <button
      key={pickKey(pk)}
      id={`${listId}-${i}`}
      type="button"
      role="option"
      aria-selected={i === sel}
      // Read with the option, since focus stays in the editor and never enters the group.
      aria-describedby={pk.kind === 'p' && pk.outside ? outsideLabel : undefined}
      className="nx-menu__item"
      data-highlighted={i === sel || undefined}
      // Keep focus (and the phone keyboard) in the editor. The click inserts,
      // so a screen reader's click or a key press on the option inserts too.
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => insertMention(pk)}
      onMouseMove={() => setHiKey(pickKey(pk))}
    >
      {pk.kind === 'all'
        ? <><span className="nx-room-glyph"><IAt /></span><span>@all</span><span className="nx-mentions__sub">{t('composer.everyone')}</span></>
        : <><Avatar p={pk.p} size={24} presence /><span>{pk.p.name}</span><span className="nx-mentions__sub">{pk.p.role ? `@${pk.p.id} · ${pk.p.role}` : `@${pk.p.id}`}</span></>}
    </button>
  )

  const placeholder = isThread ? t('thread.placeholder') : t('composer.placeholder', { room: convo?.title ?? '' })

  return (
    <div
      className="nx-composer"
      data-drag={dragging || undefined}
      onDragOver={(e) => { if (canAttach && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true) } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false) }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        if (canAttach) files.add(Array.from(e.dataTransfer.files ?? []))
      }}
    >
      <AnimatePresence initial={false}>
        {(replying || files.items.length > 0 || files.skipped) && (
          <motion.div
            className="nx-composer__chips"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={T_QUICK}
          >
            {!sending && files.items.length > 0 && (
              <ComposerFiles items={files.items} onRemove={files.remove} onRetry={files.retry} />
            )}
            {!sending && replying && (
              <span className="nx-composer__chip">
                <span className="nx-composer__chip-label">{t('composer.replyingTo', { name: replyName ?? replying.authorId })}</span>
                <span className="nx-composer__chip-text">{replying.body.slice(0, 140).replace(/\n/g, ' ')}</span>
                <IconButton small label={t('composer.cancelReply')} onClick={() => useApp.getState().setReplyingTo(convoId, null)}><IX /></IconButton>
              </span>
            )}
            {files.skipped && <span className="nx-composer__chip nx-composer__chip--error" role="alert">{skipNotice(t, files.skipped)}</span>}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {emoji && (
          <EmojiPicker
            key="emoji"
            onClose={() => setEmoji(false)}
            onEmoji={(e) => editor.current?.insertText(e)}
            onSkype={(key) => editor.current?.insertSkype(key)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {mention && picks.length > 0 && (
          <motion.div
            key="mentions"
            id={listId}
            className="nx-mentions nx-scroll"
            role="listbox"
            aria-label={t('composer.mention')}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={T_QUICK}
          >
            {picks.slice(0, outsideAt < 0 ? picks.length : outsideAt).map((pk, i) => pickRow(pk, i))}
            {outsideAt >= 0 && (
              <div role="group" aria-labelledby={outsideLabel}>
                {outsideAt > 0 && <div className="nx-menu__sep" aria-hidden />}
                <div id={outsideLabel} role="presentation" className="nx-menu__label">{t('composer.notInRoom')}</div>
                {picks.slice(outsideAt).map((pk, i) => pickRow(pk, outsideAt + i))}
              </div>
            )}
          </motion.div>
        )}
        {!mention && slash && commands.length > 0 && (
          <motion.div
            key="commands"
            id={listId}
            className="nx-mentions nx-scroll"
            role="listbox"
            aria-label={t('composer.commands')}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={T_QUICK}
          >
            <div role="presentation" className="nx-menu__label">{t('composer.commands')}</div>
            {commands.map((command, i) => (
              <button
                key={command.id}
                id={`${listId}-${i}`}
                type="button"
                role="option"
                aria-selected={i === slash.index}
                className="nx-menu__item"
                data-highlighted={i === slash.index || undefined}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => runCommand(command)}
                onMouseMove={() => setSlash({ ...slash, index: i })}
              >
                <span className="nx-slash__badge" aria-hidden>/</span>
                <span className="nx-slash__text"><b>{t('composer.poll')}</b><span>{t('composer.pollHint')}</span></span>
                <span className="nx-mentions__sub nx-mono">/{command.id}</span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>

      {!isThread && <WorkingHeads key={convoId} convoId={convoId} phone={phone} />}
      <div ref={barRef} className="nx-composer__bar">
        <IconButton label={t('composer.add')} aria-haspopup="menu" onClick={(e) => plus.toggleFrom(e.currentTarget)}><IPlus /></IconButton>
        <RichInput
          key={scope}
          ref={editor}
          defaultValue={useApp.getState().composerDrafts[scope]?.text ?? ''}
          className="nx-composer__input"
          placeholder={placeholder}
          ariaLabel={placeholder}
          maxHeight={coarse ? 140 : 200}
          enterKeyHint="send"
          onChange={(value, caret) => {
            setDraft((d) => ({ ...d, text: value }))
            detect(value, caret)
          }}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            // Images only: pasting any other kind of file is rare outside
            // clipboard hijacking, so this stays narrow.
            if (!canAttach) return
            const images: File[] = []
            for (const it of e.clipboardData?.items ?? []) {
              const f = it.kind === 'file' ? it.getAsFile() : null
              if (f && f.type.startsWith('image/')) images.push(f)
            }
            if (images.length === 0) return
            e.preventDefault()
            files.add(images)
          }}
          resolveMention={(id) => {
            const p = byId[id]
            return p ? { name: p.id === me ? t('chat.youInHeader') : p.name, initial: p.initial || p.name.charAt(0), avatarBg: p.avatarBg, kind: p.kind, avatarUrl: pictureUrlOf(p) ?? undefined } : null
          }}
        />
        <IconButton label={t('chat.emoji')} active={emoji} data-emoji-toggle onClick={() => setEmoji((v) => !v)}><ISmile /></IconButton>
        {!coarse && canSend && <Kbd>↵</Kbd>}
        <button
          type="button"
          className="nx-send"
          data-ready={canSend || undefined}
          disabled={!canSend}
          aria-label={t('composer.send')}
          aria-keyshortcuts="Enter"
          onPointerDown={(e) => e.preventDefault() /* keep the keyboard up on phones */}
          onClick={send}
        >
          <IArrowUp />
        </button>
      </div>

      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? [])
          e.target.value = ''
          files.add(picked)
        }}
      />
      <Menu
        open={plus.open}
        anchor={plus.anchor}
        onClose={plus.close}
        entries={[
          ...(canAttach ? [{ key: 'file', label: t('composer.attach'), icon: <IClip />, onSelect: () => fileInput.current?.click() }] : []),
          ...(!isThread ? [{ key: 'poll', label: t('composer.poll'), icon: <IPoll />, onSelect: openPoll }] : []),
          {
            key: 'mention',
            label: t('composer.mention'),
            icon: <IAt />,
            onSelect: () => {
              const ed = editor.current
              if (!ed) return
              ed.insertText(mentionTrigger(ed.getValue(), ed.getCaretOffset()))
              requestAnimationFrame(() => ed.focus())
            },
          },
        ]}
      />
      {poll && (
        <div className="nx-composer__poll">
          <PollComposer key={convoId} conversationId={convoId} onSubmitted={() => setPoll(false)} onCancel={() => setPoll(false)} />
        </div>
      )}
    </div>
  )
}
