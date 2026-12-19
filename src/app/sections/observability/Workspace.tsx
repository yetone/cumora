import { useMemo, useState, type ReactNode } from 'react'
import { api, type ApiAgentWorkspaceFile, type ApiAgentWorkspaceFileContent } from '@/api/client'
import { useT } from '@/lib/i18n'
import type { Participant } from '@/types'
import { bytes } from '../../format'
import { CodeBlock, RichBody } from '../../rich/RichBody'
import { linkClick, withRoute, type Route } from '../../router'
import { IChevronDown, IChevronRight, IFile, IFolder } from '../../ui/icons'
import { PopButton } from '../../ui/primitives'
import { buildFileTree, extOf, fileView, type TreeNode } from './model'
import type { ObservabilityParams } from './params'
import { Empty, ErrorLine, Failed, go, Head, PhoneBar, PhoneStack, Split, useFormat, useLoad, Waiting, type Load } from './parts'

function Tree({ route, files, selected, phone }: { route: Route; files: ApiAgentWorkspaceFile[]; selected: string | null; phone: boolean }) {
  const t = useT()
  const tree = useMemo(() => buildFileTree(files), [files])
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const toggle = (path: string) => {
    const next = new Set(closed)
    if (!next.delete(path)) next.add(path)
    setClosed(next)
  }
  const rows: ReactNode[] = []
  const walk = (nodes: TreeNode[], depth: number) => {
    for (const n of nodes) {
      const indent = { paddingLeft: 8 + depth * 16 }
      if (n.kind === 'folder') {
        const open = !closed.has(n.path)
        rows.push(
          <button key={`d:${n.path}`} type="button" className="nx-obs__node" style={indent} aria-expanded={open} onClick={() => toggle(n.path)}>
            {open ? <IChevronDown className="nx-obs__twist" /> : <IChevronRight className="nx-obs__twist" />}
            <IFolder className="nx-obs__icon" />
            <span className="nx-obs__nodename nx-mono">{n.name}</span>
          </button>,
        )
        if (open) walk(n.children, depth + 1)
      } else if (n.file) {
        const ext = extOf(n.name)
        rows.push(
          <a
            key={`f:${n.path}`}
            href={withRoute(route, { params: { file: n.path } })}
            onClick={linkClick}
            className="nx-obs__node"
            style={indent}
            aria-current={!phone && n.path === selected ? 'page' : undefined}
            data-haptic
          >
            <span className="nx-obs__twist" />
            <IFile className="nx-obs__icon" />
            <span className="nx-obs__nodename nx-mono">{n.name}</span>
            {ext && <span className="nx-chip nx-obs__ext nx-mono">{ext}</span>}
            <span className="nx-obs__size nx-mono">{bytes(n.file.size)}</span>
          </a>,
        )
      }
    }
  }
  walk(tree, 0)
  return <nav className="nx-obs__tree" aria-label={t('obs.tabWorkspace')}>{rows}</nav>
}

function FileBody({ file }: { file: Load<ApiAgentWorkspaceFileContent> }) {
  const t = useT()
  if (!file.data) {
    return file.error
      ? <Failed title={t('obs.fileFailed')} error={file.error} onRetry={() => file.reload()} />
      : <Waiting text={t('obs.fileLoading')} />
  }
  const { path, body } = file.data
  if (!body) return <Empty body={t('obs.emptyFile')} />
  const view = fileView(path)
  let content: ReactNode
  if (view.kind === 'markdown') content = <div className="nx-obs__md"><RichBody body={body} /></div>
  else if (view.kind === 'code') content = <CodeBlock lang={view.lang} code={body} />
  else content = <pre className="nx-obs__text nx-mono">{body}</pre>
  return (
    <div className="nx-obs__scroll nx-scroll">
      <div className="nx-obs__pad">
        <ErrorLine error={file.error} />
        {content}
      </div>
    </div>
  )
}

function FileView({ entry, agent, file }: { entry: ApiAgentWorkspaceFile; agent: string; file: Load<ApiAgentWorkspaceFileContent> }) {
  const t = useT()
  const f = useFormat()
  const meta = file.data ?? entry
  const facts = t(meta.lineCount === 1 ? 'obs.fileMetaOne' : 'obs.fileMeta', {
    size: bytes(meta.size),
    lines: meta.lineCount,
    time: f.ago(meta.updatedAt),
  })
  return (
    <>
      <div className="nx-obs__fvh">
        <span className="nx-obs__path nx-mono">{entry.path}</span>
        <span className="nx-obs__sub">{agent} · {facts}</span>
      </div>
      <FileBody file={file} />
    </>
  )
}

export function Workspace({ route, params, phone, agents }: { route: Route; params: ObservabilityParams; phone: boolean; agents: Participant[] }) {
  const t = useT()
  const f = useFormat()
  const agentId = params.workspaceAgent ?? agents[0]?.id ?? null
  const agentName = agents.find((a) => a.id === agentId)?.name ?? agentId ?? ''
  const files = useLoad(agentId, () => api.listAgentWorkspace(agentId as string))
  const list = files.data ?? []
  const selected = phone ? params.file : list.some((x) => x.path === params.file) ? params.file : list[0]?.path ?? null
  const entry = list.find((x) => x.path === selected) ?? null
  const file = useLoad(agentId && selected ? `${agentId}|${selected}` : null, () => api.readAgentWorkspaceFile(agentId as string, selected as string))

  const tools = (
    <PopButton
      label={t('obs.workspaceAgent')}
      value={agentId ?? ''}
      disabled={agents.length === 0}
      onChange={(id) => go({ workspaceAgent: id, file: null })}
      items={agents.length > 0 ? agents.map((a) => ({ key: a.id, label: a.name })) : [{ key: '', label: t('obs.noAgents') }]}
    />
  )
  const head = <Head tab="workspace" phone={phone} tools={tools} busy={files.busy && files.data !== undefined} onRefresh={() => { files.reload(); file.reload() }} />

  let tree: ReactNode
  if (!agentId) tree = <Empty title={t('obs.noAgents')} body={t('obs.noAgentsBody')} />
  else if (!files.data) tree = files.error ? <Failed title={t('obs.wsFailed')} error={files.error} onRetry={() => files.reload()} /> : <Waiting text={t('obs.wsLoading')} />
  else if (list.length === 0) tree = <Empty title={t('obs.wsEmpty')} body={t('obs.wsEmptyBody')} />
  else {
    tree = (
      <div className="nx-obs__scroll nx-scroll">
        <p className="nx-obs__count">{t(list.length === 1 ? 'obs.wsSummaryOne' : 'obs.wsSummary', { agent: agentName, n: f.n(list.length) })}</p>
        <ErrorLine error={files.error} />
        <Tree key={agentId} route={route} files={list} selected={selected} phone={phone} />
      </div>
    )
  }

  let detail: ReactNode = null
  if (entry && agentId) detail = <FileView key={entry.path} entry={entry} agent={agentName} file={file} />
  else if (selected && !files.data) detail = files.error ? <Failed title={t('obs.wsFailed')} error={files.error} onRetry={() => files.reload()} /> : <Waiting />
  else if (selected) detail = <Empty title={t('obs.fileGone')} body={t('obs.fileGoneBody')} />
  else if (list.length > 0) detail = <Empty title={t('obs.pickFile')} body={t('obs.pickFileBody')} />

  if (phone) {
    const back = withRoute(route, { params: { file: null } })
    return (
      <PhoneStack
        back={back}
        base={<section className="nx-obs__phone" aria-label={t('nav.observe')}>{head}{tree}</section>}
        detail={params.file === null ? null : (
          <div className="nx-obs__pushed">
            <PhoneBar back={t('obs.backToFiles')} to={back}>{t('obs.wsTitle', { agent: agentName })}</PhoneBar>
            {detail}
          </div>
        )}
      />
    )
  }
  return (
    <>
      {head}
      <Split label={t('obs.tabWorkspace')} list={tree}>{detail}</Split>
    </>
  )
}
