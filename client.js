// GitHub 仓库 · 网页半边。
//
// 在「设置 → GitHub 账号」里放一个令牌设置页：粘贴个人访问令牌 → 校验 → 存进宿主侧的
// 凭据服务；令牌只在浏览器和本机宿主之间传递，不经过对话记录。
//
// 只读写宿主半边注册的 /plugins/github-api/* 三个接口，不碰会话数据。
// 视觉沿用宿主设置页的 surface 和主题变量（--dsw-alias-*），浅色 / 深色跟随宿主。

window.__ModuleLoader__.load({
  id: 'dsh-github-api',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect } = React

    /** 宿主接口前缀，和 index.js 里的 UI_PATH 一致。 */
    const API = '/plugins/github-api'

    /** 中文文案（同时也是缺字典时的兜底）。 */
    const ZH = {
      title: 'GitHub 账号',
      subtitle: '让 AI 读写你自己 GitHub 账号里的仓库内容。私有仓库和写操作需要这里的令牌；令牌只存在本机，不会进入对话记录。',
      connected: '已连接',
      notConnected: '未配置',
      tokenInvalid: '令牌无效',
      tokenRejectedHint: '令牌可能过期、被撤销，或者复制时多了空格。换一个再试。',
      loading: '正在读取状态…',
      account: '账号',
      tokenType: '令牌类型',
      fineGrained: 'fine-grained / GitHub App',
      source: '令牌来源',
      expires: '令牌到期',
      rate: 'API 限流',
      unknown: '未知',
      replaceToken: '换一个令牌',
      removeToken: '删除令牌',
      confirmRemove: '真的删除？',
      refresh: '刷新状态',
      tokenLabel: '个人访问令牌（PAT）',
      tokenHint: 'classic 令牌勾上 repo；fine-grained 令牌要在目标仓库上给 Contents 的 Read and write（要建仓库再加 Administration）。',
      save: '保存并验证',
      saving: '验证中…',
      cancel: '取消',
      emptyToken: '先粘贴令牌再保存。',
      savedAs: '已保存到{where}，当前账号：{login}',
      savedWarning: '注意：{warning}',
      credentialStore: '本机凭据服务',
      removed: '已删除保存的令牌。',
      removedNothing: '没有可删除的令牌：当前用的是{source}。',
      removedStillInUse: '已删除保存的令牌，但还在用：{source}。',
      unknownError: '请求失败，宿主可能还没加载这个插件的设置接口。重启 DSH 后再试。',
      howTo: '怎么做这个令牌',
      howTo1: '打开 https://github.com/settings/tokens（GitHub → Settings → Developer settings → Personal access tokens）。',
      howTo2: 'classic：Generate new token (classic)，勾 repo；fine-grained：选定仓库，给 Contents 的 Read and write。',
      howTo3: '生成后复制令牌，粘到上面的输入框里保存。令牌只显示一次，记得当场复制。',
      whyNotChat: '不要把令牌粘进对话里：工具参数会留在会话记录中。已经粘过的话，到 GitHub 撤销并重新生成一个。',
      npmTitle: 'npm 发布',
      npmSubtitle: '把包发到 npm：令牌存在本机凭据服务，发布时由 AI 调用 npm_publish 工具执行，令牌不会进入对话记录。',
      npmTokenLabel: 'npm 访问令牌',
      npmTokenHint: 'npm 网站 → 头像 → Access Tokens → Generate New Token：选 Granular Access Token，Permissions 选 Read and write，Packages 选 All packages，勾上 Bypass 2FA。',
      npmSave: '保存并验证',
      npmSaving: '验证中…',
      npmAccount: 'npm 账号',
      npmRegistry: 'registry',
      npmSource: '令牌来源',
      npmReplace: '换一个令牌',
      npmRemove: '删除令牌',
      npmConfirmRemove: '真的删除？',
      npmRefresh: '刷新状态',
      npmConnected: '已配置',
      npmNotConnected: '未配置',
      npmInvalid: '令牌无效',
      npmEmpty: '先粘贴令牌再保存。',
      npmSavedAs: '已保存到{where}，npm 账号：{login}',
      npmRemoved: '已删除保存的 npm 令牌。',
      npmRemovedNothing: '没有可删除的令牌：当前用的是{source}。',
      npmRemovedStill: '已删除保存的令牌，但还在用：{source}。',
      npmHowTo: '怎么生成 npm 令牌',
      npmHowTo1: '打开 https://www.npmjs.com/settings/（右上角头像 → Access Tokens）。',
      npmHowTo2: 'Generate New Token：Permissions 选 Read and write，Packages 选 All packages，勾上 Bypass 2FA。',
      npmHowTo3: '生成后复制 npm_ 开头的令牌，粘到上面的输入框里保存。令牌只显示一次。',
      npmWhyNotChat: '不要把令牌粘进对话里：工具参数会留在会话记录中。',
      npmPublishHint: '发布：对 AI 说「用 npm_publish 发布 <目录>」即可；插件会用这里保存的令牌跑 pnpm publish，临时 .npmrc 用完就删。',
    }

    /** 英文文案。 */
    const EN = {
      title: 'GitHub account',
      subtitle: 'Let the agent read and write repositories in your own GitHub account. Private repositories and every write need the token below; it stays on this machine and never enters the conversation.',
      connected: 'Connected',
      notConnected: 'Not configured',
      tokenInvalid: 'Token rejected',
      tokenRejectedHint: 'The token may be expired, revoked, or copied with extra characters. Replace it and try again.',
      loading: 'Reading the current token…',
      account: 'Account',
      tokenType: 'Token type',
      fineGrained: 'fine-grained / GitHub App',
      source: 'Token source',
      expires: 'Expires',
      rate: 'API rate limit',
      unknown: 'unknown',
      replaceToken: 'Replace token',
      removeToken: 'Remove token',
      confirmRemove: 'Remove for sure?',
      refresh: 'Refresh',
      tokenLabel: 'Personal access token (PAT)',
      tokenHint: 'A classic token needs the repo scope; a fine-grained token needs Contents: Read and write on the target repositories (plus Administration for creating repositories).',
      save: 'Save and verify',
      saving: 'Verifying…',
      cancel: 'Cancel',
      emptyToken: 'Paste a token first.',
      savedAs: 'Saved to {where}. Signed in as {login}',
      savedWarning: 'Note: {warning}',
      credentialStore: 'the local credential service',
      removed: 'The stored token was removed.',
      removedNothing: 'Nothing to remove: the token in use comes from {source}.',
      removedStillInUse: 'The stored token was removed, but the token in use remains: {source}.',
      unknownError: 'Request failed; the host may not have this settings endpoint loaded yet. Restart DSH and try again.',
      howTo: 'How to create the token',
      howTo1: 'Open https://github.com/settings/tokens (GitHub → Settings → Developer settings → Personal access tokens).',
      howTo2: 'classic: Generate new token (classic) with the repo scope; fine-grained: pick the repositories and grant Contents: Read and write.',
      howTo3: 'Copy the token right away (it is shown once) and paste it above.',
      whyNotChat: 'Do not paste the token into the chat: tool arguments are recorded in the session. If you already did, revoke it on GitHub and create a new one.',
      npmTitle: 'npm publishing',
      npmSubtitle: 'Publish packages to npm: the token lives in the local credential service, and the agent runs npm_publish with it. The token never enters the conversation.',
      npmTokenLabel: 'npm access token',
      npmTokenHint: 'On npmjs.com: avatar → Access Tokens → Generate New Token. Pick a Granular Access Token with Read and write, All packages, and Bypass 2FA checked.',
      npmSave: 'Save and verify',
      npmSaving: 'Verifying…',
      npmAccount: 'npm account',
      npmRegistry: 'registry',
      npmSource: 'Token source',
      npmReplace: 'Replace token',
      npmRemove: 'Remove token',
      npmConfirmRemove: 'Remove for sure?',
      npmRefresh: 'Refresh',
      npmConnected: 'Configured',
      npmNotConnected: 'Not configured',
      npmInvalid: 'Token rejected',
      npmEmpty: 'Paste a token first.',
      npmSavedAs: 'Saved to {where}. npm account: {login}',
      npmRemoved: 'The stored npm token was removed.',
      npmRemovedNothing: 'Nothing to remove: the token in use comes from {source}.',
      npmRemovedStill: 'The stored token was removed, but the token in use remains: {source}.',
      npmHowTo: 'How to create the npm token',
      npmHowTo1: 'Open https://www.npmjs.com/settings/ (avatar → Access Tokens).',
      npmHowTo2: 'Generate New Token: Read and write permissions, All packages, Bypass 2FA checked.',
      npmHowTo3: 'Copy the npm_ token right away and paste it above.',
      npmWhyNotChat: 'Do not paste the token into the chat: tool arguments are recorded in the session.',
      npmPublishHint: 'To publish, ask the agent to run npm_publish for a directory; it uses the stored token, runs pnpm publish, and removes the temporary .npmrc right after.',
    }

    // 宿主设置页的 surface / 尺寸：卡片用 settings-card-fill，圆角 xl / md，小按钮 28px。
    const CSS = `
.ghp{display:flex;flex-direction:column;gap:12px;max-width:760px}
.ghp-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.ghp-title{margin:0;font-size:18px;font-weight:600;line-height:1.4;color:var(--dsw-alias-label-primary)}
.ghp-sub{margin:6px 0 0;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.ghp-badge{flex:none;border-radius:999px;padding:3px 10px;font-size:12px;line-height:1.4;white-space:nowrap;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-settings-card-fill,#ffffff)}
.ghp-badge.ok{border-color:var(--dsw-alias-state-success-primary)}
.ghp-badge.bad{border-color:var(--dsw-alias-state-error-primary)}
.ghp-card,.ghp-help{background:var(--dsw-alias-settings-card-fill,#ffffff);border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l1));border-radius:var(--dsw-radius-xl,20px)}
.ghp-card{display:flex;flex-direction:column;gap:10px;padding:14px 16px}
.ghp-kv{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:0;font-size:13px}
.ghp-kv dt{color:var(--dsw-alias-label-secondary)}
.ghp-kv dd{margin:0;color:var(--dsw-alias-label-primary);word-break:break-all}
.ghp-label{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.ghp-input{width:100%;box-sizing:border-box;height:36px;padding:0 10px;font-size:13px;font-family:ui-monospace,Consolas,monospace;border-radius:var(--dsw-radius-md,12px);border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary)}
.ghp-input:focus{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.ghp-hint{margin:0;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary)}
.ghp-actions{display:flex;flex-wrap:wrap;gap:8px}
.ghp-btn{appearance:none;cursor:pointer;height:28px;padding:0 10px;border-radius:8px;font-size:12px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-settings-card-fill,#ffffff);color:var(--dsw-alias-label-primary)}
.ghp-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.ghp-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.ghp-btn:disabled{opacity:.55;cursor:default}
.ghp-btn.primary{border-color:transparent;background:var(--dsw-alias-brand-primary);color:#ffffff}
/* 主按钮的悬停必须单独写：通用 hover 会把背景换成浅色，而白字不变，蓝底白字的按钮会变成白底白字、看起来像消失了 */
.ghp-btn.primary:hover:not(:disabled){background:var(--dsw-alias-brand-primary);color:#ffffff;box-shadow:inset 0 0 0 100px rgba(0,0,0,.08)}
.ghp-btn.danger{border-color:var(--dsw-alias-state-error-primary);background:transparent}
.ghp-btn.quiet{background:transparent}
.ghp-note{margin:0;padding:8px 10px;border-radius:var(--dsw-radius-md,12px);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-settings-card-fill,#ffffff);color:var(--dsw-alias-label-primary);font-size:12.5px;line-height:1.55;white-space:pre-line}
.ghp-note.ok{border-color:var(--dsw-alias-state-success-primary)}
.ghp-note.error{border-color:var(--dsw-alias-state-error-primary)}
.ghp-help{padding:12px 16px;font-size:12.5px;line-height:1.65;color:var(--dsw-alias-label-secondary)}
.ghp-help summary{cursor:pointer;font-weight:600;color:var(--dsw-alias-label-primary)}
.ghp-help ol{margin:8px 0 0;padding-left:18px}
.ghp-help li{margin:4px 0}
.ghp-help code{font-family:ui-monospace,Consolas,monospace;font-size:12px;background:var(--dsw-alias-bg-layer-2);border-radius:4px;padding:1px 4px}
.ghp-warn{margin:10px 0 0;padding-left:8px;border-left:2px solid var(--dsw-alias-state-warn-primary);font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary)}
`

    /** 读宿主返回的 JSON；不是 JSON 时给出可读的错误。 */
    async function readJson(response) {
      const text = await response.text()
      try {
        return text ? JSON.parse(text) : {}
      } catch {
        throw new Error(`HTTP ${response.status}：${text.slice(0, 160) || '空响应'}`)
      }
    }

    /** 设置页主体。 */
    function GithubAccountSection(props) {
      const t = props.t
      const [state, setState] = useState(undefined)
      const [draft, setDraft] = useState('')
      const [editing, setEditing] = useState(false)
      const [confirming, setConfirming] = useState(false)
      const [busy, setBusy] = useState('')
      const [message, setMessage] = useState(undefined)

      const load = React.useCallback(async () => {
        setBusy(current => current || 'load')
        try {
          const response = await fetch(`${API}/state`, { headers: { accept: 'application/json' } })
          const body = await readJson(response)
          if (!body.ok) throw new Error(body.error || `HTTP ${response.status}`)
          setState(body.state)
          setMessage(current => (current && current.tone === 'error' ? undefined : current))
        } catch (error) {
          setMessage({ tone: 'error', text: `${t('unknownError')}（${String(error?.message || error)}）` })
        } finally {
          setBusy('')
        }
      }, [t])

      useEffect(() => {
        void load()
      }, [load])

      async function submit(event) {
        if (event && event.preventDefault) event.preventDefault()
        const token = draft.trim()
        if (!token) {
          setMessage({ tone: 'error', text: t('emptyToken') })
          return
        }
        setBusy('save')
        setMessage(undefined)
        try {
          const response = await fetch(`${API}/token`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-github-api': '1', accept: 'application/json' },
            body: JSON.stringify({ token }),
          })
          const body = await readJson(response)
          if (!body.ok) throw new Error(body.error || `HTTP ${response.status}`)
          setState(body.state)
          setDraft('')
          setEditing(false)
          const where = body.state?.storedIn === '凭据服务' ? t('credentialStore') : (body.state?.storedIn || t('unknown'))
          let text = t('savedAs').replace('{where}', where).replace('{login}', body.state?.login || t('unknown'))
          if (body.state?.warning) text += `\n${t('savedWarning').replace('{warning}', body.state.warning)}`
          setMessage({ tone: 'ok', text })
        } catch (error) {
          const reason = String(error?.message || error)
          const hint = /401|403|bad credentials|未经授权/i.test(reason) ? ` —— ${t('tokenRejectedHint')}` : ''
          setMessage({ tone: 'error', text: `${reason}${hint}` })
        } finally {
          setBusy('')
        }
      }

      async function remove() {
        setBusy('remove')
        setMessage(undefined)
        try {
          const response = await fetch(`${API}/token/delete`, {
            method: 'POST',
            headers: { 'x-github-api': '1', accept: 'application/json' },
          })
          const body = await readJson(response)
          if (!body.ok) throw new Error(body.error || `HTTP ${response.status}`)
          setState(body.state)
          setConfirming(false)
          const removed = Array.isArray(body.state?.removed) ? body.state.removed : []
          const source = body.state?.source || t('unknown')
          let text
          if (!removed.length) text = t('removedNothing').replace('{source}', source)
          else if (body.state?.configured) text = t('removedStillInUse').replace('{source}', source)
          else text = t('removed')
          setMessage({ tone: removed.length ? 'ok' : 'error', text })
        } catch (error) {
          setMessage({ tone: 'error', text: String(error?.message || error) })
        } finally {
          setBusy('')
        }
      }

      const connected = state?.configured === true
      const broken = connected && Boolean(state?.error)
      const loading = state === undefined
      const showForm = !loading && (!connected || editing)
      const removable = state?.sourceKind === 'credential' || state?.sourceKind === 'file'

      const rows = []
      if (connected && !broken) {
        rows.push(['account', state.login ? `${state.login}${state.name ? `（${state.name}）` : ''}` : t('unknown')])
        rows.push([
          'tokenType',
          state.tokenKind === 'classic'
            ? `classic${state.scopes ? ` · ${state.scopes}` : ''}`
            : t('fineGrained'),
        ])
        rows.push(['source', state.source])
        if (state.expires) rows.push(['expires', state.expires])
        if (state.rate) rows.push(['rate', `${state.rate.remaining}${state.rate.limit ? ` / ${state.rate.limit}` : ''}`])
      } else if (connected) {
        rows.push(['source', state.source])
      }

      return h(
        'section',
        { className: 'ghp' },
        h('style', { key: 'ghp-style' }, CSS),
        h(
          'div',
          { className: 'ghp-head' },
          h('div', null, h('h2', { className: 'ghp-title' }, t('title')), h('p', { className: 'ghp-sub' }, t('subtitle'))),
          h(
            'span',
            { className: `ghp-badge${connected && !broken ? ' ok' : broken ? ' bad' : ''}` },
            broken ? t('tokenInvalid') : connected ? t('connected') : t('notConnected'),
          ),
        ),

        loading ? h('p', { className: 'ghp-hint' }, t('loading')) : null,

        connected
          ? h(
              'div',
              { className: 'ghp-card' },
              h(
                'dl',
                { className: 'ghp-kv' },
                rows.map(([key, value]) => [h('dt', { key: `${key}-k` }, t(key)), h('dd', { key: `${key}-v` }, value)]),
              ),
              broken ? h('p', { className: 'ghp-note error' }, `${state.error} —— ${t('tokenRejectedHint')}`) : null,
              h(
                'div',
                { className: 'ghp-actions' },
                h(
                  'button',
                  {
                    className: 'ghp-btn',
                    type: 'button',
                    onClick: () => {
                      setEditing(true)
                      setMessage(undefined)
                    },
                  },
                  t('replaceToken'),
                ),
                h(
                  'button',
                  { className: 'ghp-btn quiet', type: 'button', disabled: busy !== '', onClick: () => void load() },
                  t('refresh'),
                ),
                removable
                  ? confirming
                    ? h(
                        'button',
                        { className: 'ghp-btn danger', type: 'button', disabled: busy !== '', onClick: () => void remove() },
                        t('confirmRemove'),
                      )
                    : h('button', { className: 'ghp-btn quiet', type: 'button', onClick: () => setConfirming(true) }, t('removeToken'))
                  : null,
              ),
            )
          : null,

        showForm
          ? h(
              'form',
              { className: 'ghp-card', onSubmit: submit },
              h('label', { className: 'ghp-label', htmlFor: 'ghp-token' }, t('tokenLabel')),
              h('input', {
                id: 'ghp-token',
                className: 'ghp-input',
                type: 'password',
                value: draft,
                autoComplete: 'off',
                spellCheck: false,
                placeholder: 'ghp_… / github_pat_…',
                disabled: busy !== '',
                onChange: event => setDraft(event.target.value),
              }),
              h('p', { className: 'ghp-hint' }, t('tokenHint')),
              h(
                'div',
                { className: 'ghp-actions' },
                h(
                  'button',
                  { className: 'ghp-btn primary', type: 'submit', disabled: busy !== '' },
                  busy === 'save' ? t('saving') : t('save'),
                ),
                connected
                  ? h(
                      'button',
                      {
                        className: 'ghp-btn quiet',
                        type: 'button',
                        onClick: () => {
                          setEditing(false)
                          setDraft('')
                          setMessage(undefined)
                        },
                      },
                      t('cancel'),
                    )
                  : null,
              ),
            )
          : null,

        message ? h('p', { className: `ghp-note ${message.tone}`, role: 'status' }, message.text) : null,

        h(
          'div',
          { className: 'ghp-help' },
          h(
            'details',
            null,
            h('summary', null, t('howTo')),
            h('ol', null, h('li', null, t('howTo1')), h('li', null, t('howTo2')), h('li', null, t('howTo3'))),
          ),
          h('p', { className: 'ghp-warn' }, t('whyNotChat')),
        ),
      )
    }

    /** npm 发布设置页：只管令牌，发布动作留给 npm_publish 工具。 */
    function NpmPublishSection(props) {
      const t = props.t
      const [state, setState] = useState(undefined)
      const [draft, setDraft] = useState('')
      const [editing, setEditing] = useState(false)
      const [confirming, setConfirming] = useState(false)
      const [busy, setBusy] = useState('')
      const [message, setMessage] = useState(undefined)

      const load = React.useCallback(async () => {
        setBusy(current => current || 'load')
        try {
          const response = await fetch(`${API}/npm/state`, { headers: { accept: 'application/json' } })
          const body = await readJson(response)
          if (!body.ok) throw new Error(body.error || `HTTP ${response.status}`)
          setState(body.state)
        } catch (error) {
          setMessage({ tone: 'error', text: `${t('unknownError')}（${String(error?.message || error)}）` })
        } finally {
          setBusy('')
        }
      }, [t])

      useEffect(() => {
        void load()
      }, [load])

      async function submit(event) {
        if (event && event.preventDefault) event.preventDefault()
        const token = draft.trim()
        if (!token) {
          setMessage({ tone: 'error', text: t('npmEmpty') })
          return
        }
        setBusy('save')
        setMessage(undefined)
        try {
          const response = await fetch(`${API}/npm/token`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-github-api': '1', accept: 'application/json' },
            body: JSON.stringify({ token }),
          })
          const body = await readJson(response)
          if (!body.ok) throw new Error(body.error || `HTTP ${response.status}`)
          setState(body.state)
          setDraft('')
          setEditing(false)
          const where = body.state?.storedIn === '凭据服务' ? t('credentialStore') : (body.state?.storedIn || t('unknown'))
          let text = t('npmSavedAs').replace('{where}', where).replace('{login}', body.state?.login || t('unknown'))
          if (body.state?.warning) text += `\n${t('savedWarning').replace('{warning}', body.state.warning)}`
          setMessage({ tone: 'ok', text })
        } catch (error) {
          const reason = String(error?.message || error)
          const hint = /401|403/i.test(reason) ? ` —— ${t('tokenRejectedHint')}` : ''
          setMessage({ tone: 'error', text: `${reason}${hint}` })
        } finally {
          setBusy('')
        }
      }

      async function remove() {
        setBusy('remove')
        setMessage(undefined)
        try {
          const response = await fetch(`${API}/npm/token/delete`, {
            method: 'POST',
            headers: { 'x-github-api': '1', accept: 'application/json' },
          })
          const body = await readJson(response)
          if (!body.ok) throw new Error(body.error || `HTTP ${response.status}`)
          setState(body.state)
          setConfirming(false)
          const removed = Array.isArray(body.state?.removed) ? body.state.removed : []
          let text
          if (!removed.length) text = t('npmRemovedNothing').replace('{source}', body.state?.source || t('unknown'))
          else if (body.state?.configured) text = t('npmRemovedStill').replace('{source}', body.state.source)
          else text = t('npmRemoved')
          setMessage({ tone: removed.length ? 'ok' : 'error', text })
        } catch (error) {
          setMessage({ tone: 'error', text: String(error?.message || error) })
        } finally {
          setBusy('')
        }
      }

      const configured = state?.configured === true
      const broken = configured && Boolean(state?.error)
      const loading = state === undefined
      const showForm = !loading && (!configured || editing)
      const removable = state?.sourceKind === 'credential' || state?.sourceKind === 'file'

      const rows = []
      if (configured && !broken) {
        rows.push(['npmAccount', state.login || t('unknown')])
        rows.push(['npmSource', state.source])
        if (state.registry) rows.push(['npmRegistry', state.registry])
      } else if (configured) {
        rows.push(['npmSource', state.source])
      }

      return h(
        'section',
        { className: 'ghp' },
        h('style', { key: 'ghp-style' }, CSS),
        h(
          'div',
          { className: 'ghp-head' },
          h('div', null, h('h2', { className: 'ghp-title' }, t('npmTitle')), h('p', { className: 'ghp-sub' }, t('npmSubtitle'))),
          h(
            'span',
            { className: `ghp-badge${configured && !broken ? ' ok' : broken ? ' bad' : ''}` },
            broken ? t('npmInvalid') : configured ? t('npmConnected') : t('npmNotConnected'),
          ),
        ),

        loading ? h('p', { className: 'ghp-hint' }, t('loading')) : null,

        configured
          ? h(
              'div',
              { className: 'ghp-card' },
              h(
                'dl',
                { className: 'ghp-kv' },
                rows.map(([key, value]) => [h('dt', { key: `${key}-k` }, t(key)), h('dd', { key: `${key}-v` }, value)]),
              ),
              broken ? h('p', { className: 'ghp-note error' }, `${state.error} —— ${t('npmTokenHint')}`) : null,
              h(
                'div',
                { className: 'ghp-actions' },
                h(
                  'button',
                  { className: 'ghp-btn', type: 'button', onClick: () => { setEditing(true); setMessage(undefined) } },
                  t('npmReplace'),
                ),
                h(
                  'button',
                  { className: 'ghp-btn quiet', type: 'button', disabled: busy !== '', onClick: () => void load() },
                  t('npmRefresh'),
                ),
                removable
                  ? confirming
                    ? h(
                        'button',
                        { className: 'ghp-btn danger', type: 'button', disabled: busy !== '', onClick: () => void remove() },
                        t('npmConfirmRemove'),
                      )
                    : h('button', { className: 'ghp-btn quiet', type: 'button', onClick: () => setConfirming(true) }, t('npmRemove'))
                  : null,
              ),
            )
          : null,

        showForm
          ? h(
              'form',
              { className: 'ghp-card', onSubmit: submit },
              h('label', { className: 'ghp-label', htmlFor: 'ghp-npm-token' }, t('npmTokenLabel')),
              h('input', {
                id: 'ghp-npm-token',
                className: 'ghp-input',
                type: 'password',
                value: draft,
                autoComplete: 'off',
                spellCheck: false,
                placeholder: 'npm_…',
                disabled: busy !== '',
                onChange: event => setDraft(event.target.value),
              }),
              h('p', { className: 'ghp-hint' }, t('npmTokenHint')),
              h(
                'div',
                { className: 'ghp-actions' },
                h('button', { className: 'ghp-btn primary', type: 'submit', disabled: busy !== '' }, busy === 'save' ? t('npmSaving') : t('npmSave')),
                configured
                  ? h(
                      'button',
                      {
                        className: 'ghp-btn quiet',
                        type: 'button',
                        onClick: () => { setEditing(false); setDraft(''); setMessage(undefined) },
                      },
                      t('cancel'),
                    )
                  : null,
              ),
            )
          : null,

        message ? h('p', { className: `ghp-note ${message.tone}`, role: 'status' }, message.text) : null,

        h(
          'div',
          { className: 'ghp-help' },
          h(
            'details',
            null,
            h('summary', null, t('npmHowTo')),
            h('ol', null, h('li', null, t('npmHowTo1')), h('li', null, t('npmHowTo2')), h('li', null, t('npmHowTo3'))),
          ),
          h('p', { className: 'ghp-hint' }, t('npmPublishHint')),
          h('p', { className: 'ghp-warn' }, t('npmWhyNotChat')),
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 文案走 Client 的 locale 服务；服务不可用时用中文兜底。
        let translate = key => (ZH[key] === undefined ? key : ZH[key])
        const locale = ctx.get('locale')
        if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
          try {
            ctx.effect(() => locale.register('githubRepos', 'zh', ZH))
            ctx.effect(() => locale.register('githubRepos', 'en', EN))
            const bound = locale.bind('githubRepos')
            translate = key => {
              try {
                const value = bound(key)
                return value && value !== key ? value : (ZH[key] === undefined ? key : ZH[key])
              } catch {
                return ZH[key] === undefined ? key : ZH[key]
              }
            }
          } catch (error) {
            console.error('github-api: 注册文案失败，用中文兜底', error)
          }
        }

        const GithubSection = props => h(GithubAccountSection, { ...props, t: translate })
        const NpmSection = props => h(NpmPublishSection, { ...props, t: translate })

        ctx.slots.inject('settings.section', () => ctx.slots.register(
          {
            name: 'settings.section',
            id: 'github-api',
            order: 40,
            label: () => translate('title'),
          },
          GithubSection,
        ))

        ctx.slots.inject('settings.section', () => ctx.slots.register(
          {
            name: 'settings.section',
            id: 'npm-publish',
            order: 41,
            label: () => translate('npmTitle'),
          },
          NpmSection,
        ))
      },
    }
  },
})
