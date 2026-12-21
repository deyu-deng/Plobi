// Desktop i18n type contract.
//
// `Translations` is the single source of truth for every translatable string
// surface. Fully translated locale files may satisfy this interface directly;
// partial locales should use `defineLocale()` so missing desktop-only strings
// fall back to English while new keys remain type-checked.

export type Locale = 'en' | 'zh' | 'zh-hant' | 'ja'

export type ToolTitleKey =
  | 'browser_click'
  | 'browser_exec'
  | 'browser_fill'
  | 'browser_navigate'
  | 'browser_snapshot'
  | 'browser_take_screenshot'
  | 'browser_type'
  | 'clarify'
  | 'cronjob'
  | 'edit_file'
  | 'execute_code'
  | 'image_generate'
  | 'list_files'
  | 'patch'
  | 'read_file'
  | 'search_files'
  | 'session_search_recall'
  | 'terminal'
  | 'todo'
  | 'vision_analyze'
  | 'web_extract'
  | 'web_search'
  | 'write_file'

interface ToolTitleCopy {
  done: string
  pending: string
  pendingAction: string
}

interface ModeOptionCopy {
  label: string
  description: string
}

interface AuxTaskCopy {
  label: string
  hint: string
}

export interface Translations {
  /**
   * 插件界面显示名：键＝插件在 `plugins/` 下的相对路径（`/` 换 `-`），例如
   * `plobi-agenda`、`model-providers-deepseek`。各插件目录下的 `plugin.yaml` 顶层
   * `display_name` 只写 `pluginNames.<键>`，界面按当前语言在这张表里取名字。
   *
   * 这么定的原因：清单是**后端读的数据**，不能按语言分叉；名字又必须跟着界面语言走，
   * 所以清单放键、四份字典放值。牌子名（Anthropic / DeepSeek / Slack…）不翻，
   * 中文叫法（「钉钉」「飞书」「工作区文件」）才翻。
   */
  pluginNames: Record<string, string>
  /**
   * 插件一句话简介：键＝插件目录名（如 `agenda`、`provider-deepseek`）。
   * 各插件目录下的 `plugin.json` 顶层 `description` 写 `pluginDescriptions.<键>`，
   * 界面按当前语言查这张表；第三方明文描述原样显示。
   */
  pluginDescriptions: Record<string, string>
  common: {
    apply: string
    back: string
    save: string
    saving: string
    cancel: string
    change: string
    choose: string
    clear: string
    close: string
    collapse: string
    confirm: string
    connect: string
    connecting: string
    continue: string
    copied: string
    copy: string
    errorDetails: string
    hideDetails: string
    copyDetails: string
    detailsCopied: string
    copyFailed: string
    delete: string
    docs: string
    done: string
    error: string
    expand: string
    failed: string
    formatJson: string
    free: string
    loading: string
    notSet: string
    refresh: string
    remove: string
    replace: string
    retry: string
    run: string
    send: string
    set: string
    skip: string
    update: string
    tryHint: (term: string) => string
    on: string
    off: string
  }

  fileMenu: {
    revealFinder: string
    revealExplorer: string
    revealFileManager: string
    revealInSidebar: string
    copyPath: string
    copyRelativePath: string
    rename: string
    delete: string
    renameTitle: string
    renameLabel: string
    deleteTitle: (name: string) => string
    deleteBody: string
    pathCopied: string
  }

  boot: {
    ready: string
    desktopBootFailedWithMessage: (message: string) => string
    sidecars: {
      deferredHint: string
      deferredTitle: string
      /** WP-DEFERRED-PLAINTEXT-RENDER：屏上那一格不许印 `deferred`/`red` 这种状态码字面，得说人话——这一波还没接，还是试过没起来。 */
      stateDeferred: string
      stateRed: string
      /** Card heading for a `red` row — the one state that may alarm. */
      redTitle: string
      redHint: string
      /**
       * R-082 user tier: one sentence naming the disconnected subsystem, shown
       * as the fault card's message. `port` arrives pre-formatted (":5030") or
       * empty. The developer instructions stay in the collapsed detail.
       */
      redUserMessage: (name: string, port: string) => string
      /** R-082 user tier: the one action button on the fault card. */
      goToCollectionSettings: string
      /** Prefix for the enable steps carried by every non-ready row. */
      enableLabel: string
      statusbarDeferred: (count: number) => string
    }
    /**
     * R-083 — copy for the module-graph retry card. Mirrored byte-for-byte in
     * src/lib/boot-recovery.ts (which cannot import the i18n runtime — that
     * module graph is the thing that broke); boot-recovery.test.ts guards the
     * parity.
     */
    recovery: {
      description: string
      details: string
      retry: string
      title: string
    }
    steps: {
      connectingGateway: string
      loadingSettings: string
      loadingSessions: string
      startingDesktopConnection: string
      startingPlobiDesktop: string
    }
    errors: {
      backgroundExited: string
      backgroundExitedDuringStartup: string
      backendStopped: string
      desktopBootFailed: string
      gatewayConnectionLost: string
      gatewaySignInRequired: string
      ipcBridgeUnavailable: string
    }
    failure: {
      title: string
      description: string
      remoteTitle: string
      remoteDescription: string
      retry: string
      repairInstall: string
      useLocalGateway: string
      openLogs: string
      repairHint: string
      remoteSignInHint: string
      hideRecentLogs: string
      showRecentLogs: string
      signedInTitle: string
      signedInMessage: string
      signInIncompleteTitle: string
      signInIncompleteMessage: string
      signInFailed: string
      signInToRemoteGateway: string
      signInWithProvider: (provider: string) => string
      identityProvider: string
    }
  }

  notifications: {
    region: string
    hide: string
    show: string
    more: (count: number) => string
    clearAll: string
    dismiss: string
    details: string
    copyDetail: string
    copyDetailFailed: string
    backendOutOfDateTitle: string
    backendOutOfDateMessage: string
    installMethodUnsupportedTitle: string
    updatePlobi: string
    updateReadyTitle: string
    updateReadyMessage: (count: number) => string
    seeWhatsNew: string
    errors: {
      elevenLabsNeedsKey: string
      elevenLabsRejectedKey: string
      methodNotAllowed: string
      microphonePermission: string
      openaiRejectedApiKey: string
      openaiRejectedApiKeyWithStatus: (status: string) => string
      openaiTtsNeedsKey: string
    }
    voice: {
      configureSpeechToText: string
      couldNotStartSession: string
      microphoneAccessDenied: string
      microphoneConstraintsUnsupported: string
      microphoneFailed: string
      microphoneInUse: string
      microphonePermissionDenied: string
      microphoneStartFailed: string
      microphoneUnsupported: string
      noMicrophone: string
      noSpeechDetected: string
      playbackFailed: string
      recordingFailed: string
      transcriptionFailed: string
      transcriptionUnavailable: string
      tryRecordingAgain: string
      unavailable: string
    }
    // Native OS notification copy (titles + generic fallback bodies). Dynamic
    // bodies (the agent's reply, a command, an error) are passed through raw.
    native: {
      approvalTitle: string
      approveAction: string
      rejectAction: string
      inputTitle: string
      inputBody: string
      turnDoneTitle: string
      turnDoneBody: string
      turnErrorTitle: string
      backgroundDoneTitle: string
      backgroundFailedTitle: string
    }
    // Fired by the gateway when the base refused to persist a turn because the
    // conversation had already moved to another device (multi-device lease).
    // Without this the turn simply left no trace on this side.
    leaseLost: {
      title: string
      body: string
    }
  }

  remoteDisplayBanner: {
    message: (reason: string) => string
  }

  titlebar: {
    hideSidebar: string
    showSidebar: string
    search: string
    searchTitle: string
    swapSidebarSides: string
    swapSidebarSidesTitle: string
    hideRightSidebar: string
    maximizeCard: string
    restoreCard: string
    collapseWorkbench: string
    expandWorkbench: string
    restoreWorkbench: string
    showChatOnly: string
    restoreChat: string
    workbenchBackToRight: string
    exitFocus: string
    showRightSidebar: string
    muteHaptics: string
    unmuteHaptics: string
    openSettings: string
    openPlugins: string
    openStarmap: string
    openKeybinds: string
  }

  keybinds: {
    title: string
    subtitle: (open: string) => string
    rebind: string
    reset: string
    resetAll: string
    pressKey: string
    set: string
    conflictWith: (label: string) => string
    categories: Record<string, string>
    actions: Record<string, string>
  }

  language: {
    label: string
    description: string
    saving: string
    saveError: string
    switchTo: string
    searchPlaceholder: string
    noResults: string
  }

  settings: {
    closeSettings: string
    exportConfig: string
    importConfig: string
    resetToDefaults: string
    resetConfirm: string
    exportFailed: string
    resetFailed: string
    /** 协作 › 客席那一屏的屏内说明（一屏一段：只说谁能接活）。 */
    seat: {
      note: string
    }
    nav: {
      providers: string
      providerAccounts: string
      providerApiKeys: string
      providerSubscriptions: string
      gateway: string
      apiKeys: string
      keysTools: string
      keysSettings: string
      mcp: string
      archivedChats: string
      about: string
      notifications: string
      network: string
      devices: string
      sources: string
      offload: string
      /** 协作 › 客席（12-08：自动化＝客席，与名手并排两屏）。 */
      guestSeat: string
      collaborationManage: string
      capabilities: string
      plugins: string
      /** 十五章章名（规格 `settings-taxonomy.md` v2.0：单概念、不带「与」）。 */
      chapterAppearance: string
      chapterAbout: string
      chapterAgents: string
      chapterConnections: string
      chapterData: string
      chapterDisplay: string
      chapterExtensions: string
      chapterMemory: string
      chapterModel: string
      chapterPermission: string
      chapterPlugins: string
      pluginMarket: string
      chapterRuntime: string
      chapterSound: string
      /** 章内一层子 tab 的名字（规格 §3：不进路由，只换这一组条目）。 */
      tabAppearanceEcho: string
      tabAppearanceGuide: string
      tabAppearanceTheme: string
      tabConnectionsGateway: string
      /** 连接章的「设备」格（12-07 新开）：配对 + 统一管理已连接设备。
       *  与导航格 `devices` 同值——两处说同一个东西，不许各叫各的。 */
      tabConnectionsDevices: string
      tabConnectionsLsp: string
      tabConnectionsCollectors: string
      tabConnectionsNetwork: string
      tabConnectionsPanels: string
      tabDisplayMessages: string
      tabDisplayReasoning: string
      tabDisplayStreaming: string
      tabDisplayTools: string
      tabExtensionsGoals: string
      tabExtensionsSkills: string
      tabExtensionsWeb: string
      tabModelAuxiliary: string
      tabModelBehavior: string
      tabModelBudget: string
      tabModelValidation: string
      tabPermissionApprovals: string
      tabPermissionFences: string
      tabPermissionOutput: string
      tabPermissionSecurity: string
    }
    /** 设置屏里**「插件」那一段**（深档机制第四刀）：已装插件要什么能力。 */
    plugins: {
      title: string
      description: string
      required: string
      optional: string
      unbounded: string
      empty: string
      emptyTitle: string
      failed: string
      loading: string
      /** 分区标题：宿主自带的插件。 */
      installedSection: string
      /** 分区标题：给 Plobi 加能力或接服务的插件（backend／platform）。 */
      integrationsSection: string
      /** 分区标题：模型供应商（与「模型供应商」设置页共用同一批接入）。 */
      providersSection: string
      /** 分区标题：还在试的插件（声明 `experimental: true`）。 */
      experimentalSection: string
      /** 行末那枚蓝标。 */
      experimentalBadge: string
      registryTitle: string
      registryNote: string
      registryLoading: string
      registryEmpty: string
      registryError: string
      registrySearchPlaceholder: string
      /** 区标题上那句说明（这一行是给谁看的）。 */
      installedSectionNote: string
      integrationsSectionNote: string
      /** 说清「这里与『模型供应商』设置页是同一批接入」。 */
      providersSectionNote: string
      /** 折叠着时卡里那一句（默认折起来不占屏）。 */
      providersCollapsed: string
      /** 分区标题：客席插件（一家外部 AI 软件一张声明书，声明 `kind: guest-surface`）。 */
      guestsSection: string
      /** 说清「装一张就等于让首席能指挥这一家的会话」。 */
      guestsSectionNote: string
      guestsCollapsed: string
      expandGroup: string
      collapseGroup: string
      /** 卡片里那颗「打开它的设置」（插件自己声明了设置段才画）。 */
      openSettings: string
      experimentalSectionNote: string
      /** 组标题上的数量那一截（`内置插件（10 个）`）。 */
      groupCount: (count: number) => string
      /** 「市场」那一格。 */
      marketTitle: string
      marketNote: string
      /** 顶部两个动作。 */
      addPlugin: string
      addFromThirdParty: string
      addFromThirdPartyNote: string
      addFromAgent: string
      addFromAgentNote: string
      refresh: string
      /** 添加插件那个面板：安装第三方那一路。 */
      install: string
      installPlaceholder: string
      installDone: string
      installFailed: string
      /** 让 Agent 创建那一路：给一句可改的提示词，复制走。 */
      createPrompt: string
      copied: string
      /** 行末那几枚提示与兜底文案。 */
      authNeeded: string
      noCapabilities: string
      /** 卡片里「这个插件往工作区放的那几格页签」那一行小标题。 */
      workspaceTabs: string
      saveFailed: string
      /** 卸载那一条：只出现在装进来的行上（`can_remove`），两段式确认。 */
      remove: string
      removeConfirm: string
      removeCancel: string
      removeNote: string
      /** 开关那一行的悬停说明与状态词。 */
      toggleHint: string
      enabled: string
      disabled: string
      /** 插件来源（`source` 字段）在人话里的叫法。 */
      sourceLabels: Record<string, string>
      /** 每项能力**屏上叫什么**（键＝能力名）。 */
      capabilityNames: Record<string, string>
      /** 每项能力**一句话说明**（键＝能力名）。 */
      capabilityDescriptions: Record<string, string>
      /** 第一层·总闸那一组：标题、开关那一行的字、以及开关开/关时那句说明。 */
      bridgeTitle: string
      bridgeHint: string
      bridgeNote: string
      bridgeOffNote: string
      /**
       * 第二层·按插件批准（`plugins.bridge_grants`）：卡片里那颗开关的字、
       * 一句说明、实验性插件的置灰理由，以及总闸关着时的"暂不生效"提示。
       */
      approveTitle: string
      approveHint: string
      approveExperimental: string
      approveGateOff: string
      /**
       * 第一刀·批准绑内容指纹：宿主没给指纹时无法授权、以及"要重新点一次"的那两行
       * （`reapproveChanged`＝插件内容变了，`reapproveLegacy`＝记录是旧版裸 `true`）。
       */
      approveUnavailable: string
      reapproveTitle: string
      reapproveChangedHint: string
      reapproveLegacyHint: string
      /** 卡片里「这个插件声明了哪些能力」那一块。 */
      declaredTitle: string
      declaredNone: string
      accessRead: string
      accessWrite: string
      writeNotDeclared: string
      writeNotDeclaredHint: string
      /** 卡片里「最近被拒」那一块。 */
      denialsTitle: string
      denialLine: (request: string, code: string) => string
      denialMore: (count: number) => string
      /**
       * A2·插件页止血：「系统组件」那一组（后端组件与纯系统件）。默认收起、排在最后、
       * **不隐藏**——用户仍能点开把它关掉。
       */
      systemSection: string
      systemSectionNote: string
      systemCollapsed: string
      /** A2·卡片区顶上的搜索与排序。 */
      searchPlaceholder: string
      searchClear: string
      searchEmptyTitle: string
      searchEmpty: string
      sortLabel: string
      sortByName: string
      sortByStatus: string
      /** A2·卡片状态位那四句（已启用／已关闭／从未启用／加载失败）。 */
      statusEnabled: string
      statusDisabled: string
      statusNeverEnabled: string
      statusFailed: string
      /** A2·技术标识那一行（`技术标识 plobi-agenda`）：内部名只在副标题里露一次。 */
      technicalId: (name: string) => string
      /** A2·某张卡的开关没保存成功：文案要带插件名与原因，并告诉用户能重试。 */
      rowSaveFailed: (name: string, reason: string) => string
      /** A2·页签没给名字时的兜底，不许把 `workspace/tabs/xxx` 这种内部 id 给用户看。 */
      untitledTab: string
      dismissNotice: string
    }
    offload: {
      title: string
      note: string
      loading: string
      refresh: string
      probedAt: string
      usable: string
      blocked: string
      login: string
      loginYes: string
      loginNo: string
      loginUnknown: string
      hintSaysMaybe: string
      today: string
      lastAt: string
      itSaid: string
      resumeYes: string
      resumeNo: string
      sessionId: string
      intro: Record<string, string>
      introFallback: string
      allowSwitch: string
      setup: string
      switchOff: string
      installGuide: string
      installCommand: string
      installPage: string
      installThen: string
      notWired: string
      /** 这一族那一行的账号下拉（多账号体系，11-16）。 */
      accountLabel: string
      /** 厂商那边当前登录着的那一个（在下拉里标出来）。 */
      accountCurrent: string
      /** 这一族有几个身份（进悬停，不上屏）。 */
      accountTip: (count: number) => string
      loginGuide: string
      notInstalled: string
      /** 只装了图形版（.app 界面）、没有命令行入口（P2 单列那一档）。 */
      guiOnly: (path: string) => string
      sessionsTitle: string
      sessionsNote: string
      sessionsReadable: string
      sessionsUnreadable: string
      sessionsCount: string
      sessionsSendable: string
      sessionsReadOnly: string
    }
    /**
     * 连接章的「设备」格（12-07）。只说**两台机器之间那条线**：配对令牌只发一次、
     * 授了哪几类、最后一次露面是什么时候——镜像怎么合并是后端的规矩，不在这页讲。
     */
    devices: {
      title: string
      description: string
      empty: string
      emptyHint: string
      pair: string
      pairing: string
      paired: string
      unpaired: string
      tokenTitle: string
      tokenHint: string
      /** 配对是双向的：对端先铸好令牌时，这颗输入框接它。留空＝由本机现铸一枚。 */
      tokenInput: string
      tokenInputPlaceholder: string
      tokenInputHint: string
      /** 已配对设备上「同步一次」那一下（`devices.sync`）。 */
      sync: string
      syncing: string
      synced: string
      scopesTitle: string
      scopesHint: string
      /** 后端 `SCOPES` 的三个名字翻成人话；没登记的名字原样显示（机器词不进这张表）。 */
      scopeAgentConfig: string
      scopeChatHistory: string
      scopeMemorySummary: string
      lastSeen: (when: string) => string
      neverSeen: string
      loadFailed: string
      actionFailed: string
      retry: string
    }
    sources: {
      /** 一条轴：这条数据**从哪来**（10-27 收的，见 `registry.py` 那一格与
       *  `Docs/tasks/source-category-tags-task.md`）。「是什么形状」不在这里——那是池里的 `kind`。 */
      categories: {
        /** 本机装好的一个客户端（微信、钉钉、幕布）。 */
        software: string
        /** 一个网站/Web 系统（学在浙大、本科教务）。 */
        site: string
        /** 「配对一台设备」那一格（用户 10-25 拍的两格之一）。 */
        device: string
        /** 「给一个订阅地址，且一类里可多条」那一格。 */
        feed: string
        email: string
        /** 用户往某目录放的那一个文件（课表 .ics）。 */
        file: string
        custom: string
      }
      /** 顶部那一排标签：这条数据在池里是什么形状（真源=池里那条 `kind`，10-27）。
       *  **只画翻得成人话的**：没在这张表里的 `kind` 是机器词，不进 chip 那一排。 */
      tags: {
        class: string
        ddl: string
        doc: string
        event: string
        mail: string
        material: string
        meeting: string
        message: string
        note: string
        task: string
      }
      /** 按会话准入的那一条（微信、钉钉）在抽屉里那份名单说的话。
       *  名单与准入状态都来自后端那两只声明的手，界面不认识任何信源的名字。 */
      conversations: {
        collect: string
        empty: string
        exclude: string
        excludedOf: string
        filter: string
        kinds: { group: string; official: string; private: string }
        loading: string
        summary: string
        unnamed: string
        unavailable: string
        unreadable: string
        writeFailed: string
      },
      emptyExternal: string
      /**
       * 首次配置字段的显示名，**按 key 查**。查不到时界面回退到后端声明里那个英文
       * 缺省值——所以第三方信源包零改动就能出现在界面上，只是没翻译。
       */
      fields: Record<string, string>
      /** 大类那一段的头：折叠/展开给 aria-label，errors 带 `{n}`（0 条报错时不画那半句）。 */
      /** 格子旁边那句指路，键是 `<信源>.<字段>`；查不到就退回这条自己声明的 help。 */
      fieldsHelp?: Record<string, string>
      groups: {
        collapse: string
        errors: string
        expand: string
      }
      install: string
      installFailed: string
      installPlaceholder: string
      /**
       * 装第三方包那一格必须说的那一句。不是免责声明——是事实：pip 包在装的
       * 时候就会跑自己的代码。纪律「不许描述不存在的机制」在这里的反面就是
       * 「不许把它说得比实际更轻」。**一句话**（用户 10-19 第二轮：界面上只留
       * 最短的那一句）。
       */
      installsForeignCode: string
      installed: string
      installedNone: string
      loadingLog: string
      loadFailed: string
      packageName: string
      remove: string
      removeFailed: string
      saveFailed: string
      saveSetup: string
      browse: string
      browseFailed: string
      sidecarUp: string
      sidecarNotUp: string
      sidecarDown: string
      sidecarNotDown: string
      switchFailed: string
      title: string
      tryFailed: string
      tryRunsForReal: string
      tryRunning: string
      /** 三态那一行（后端算的 `status`）。只有出错态多一行原因，正常态什么都不多写。 */
      /** 抽屉那几格读数 + 频率预设（键是 `sources/setup-fields.tsx` 那张表）。 */
      statusConnected: string,
      statusDisconnected: string,
      statusError: string,
      drawerEvery: string
      timeJustNow: string
      timeMinutesAgo: string
      timeHoursAgo: string
      timeDaysAgo: string
      timeMinutesIn: string
      timeHoursIn: string
      timeDaysIn: string
      drawerLastRun: string,
      drawerNextRun: string,
      drawerNeverRun: string,
      drawerNextEveryRound: string,
      drawerPoolCount: string,
      drawerPoolUnreadable: string,
      drawerAgendaCount: string,
      syncNow: string,
      cadenceModeEveryRound: string
      cadenceModeEveryHours: string
      cadenceModeDaily: string
      cadenceModeWeekly: string
      /** `{n}` 会换成小时数（同 `agentMenuArchiveConfirmBody` 那套占位符写法）。 */
      cadenceEveryDays: string
      cadenceEveryHours: string
      cadenceEveryMinutes: string
      cadenceAdvanced: string
      cadenceDial: string
      cadenceDialHint: string
      cadenceEveryN: string
      cadenceNumber: string
      cadenceUnit: string
      cadenceUnits: Record<'days' | 'hours' | 'minutes', string>
      /** 周几：键是 `0`..`6`（0=周日），值是该语言的短名。 */
      cadenceWeekdays: Record<string, string>
      cadenceCustom: string,
      cadencePresets: Record<string, string>,
      unknownSource: string,
      /**
       * 「原因」那一句 —— **键就是后端的 `status_code`**（`sources_api.status_of`）。
       *
       * 用户 10-22 拍的是：行上只给人看一句这种人话，执行方逐字那句原话进抽屉。
       * 查不到这一码时界面落下面那个 `reasonUnknown`，**不许把码打上屏**（裁定 45.4）。
       * 同义的几码（`ready` / `ok` / `per_round`）共用同一句；没列进来的码由界面落到
       * `reasonUnknown` 那一句，所以第三方采集器新增一个状态词，屏上也不会变成空白。
       */
      reasons: Record<string, string>,
      reasonUnknown: string,
      drawerReason: string,
      /** 抽屉里那一行「上一轮自己怎么说」——**逐字**，不转述（P6）。 */
      drawerRunNote: string
      /** 「这台机器给不给得出它要的前提」那一句的标签（后端 `probe` 那一格）。 */
      drawerProbe: string
    }
    network: {
      addExit: string
      addGroup: string
      addNode: string
      addRule: string
      binary: string
      catchAll: string
      credEnv: string
      direct: string
      engine: string
      engineOnly: string
      envDropped: string
      exits: string
      groups: string
      importPath: string
      importPool: string
      importSub: string
      subUrl: string
      intro: string
      match: string
      members: string
      name: string
      nodes: string
      port: string
      server: string
      proxyApplied: string
      proxyDeclaredNotApplied: string
      proxyNotOurs: string
      proxyOurs: string
      proxyUnsupported: string
      refused: string
      remove: string
      rules: string
      save: string
      saved: string
      status: string
      systemProxy: string
      title: string
      type: string
      url: string
      allowForeignRetry: string
      credMovedToEnv: (names: string) => string
      engineNotRead: string
      importPasted: string
      importedCount: (format: string, nodes: number, groups: number) => string
      modeGlobal: string
      modeRule: string
      needEnvVars: (names: string) => string
      noMembersPaste: string
      noMembersSub: string
      notLoaded: string
      panelAll: string
      panelEmpty: string
      pasteHint: string
      powerOff: string
      powerOn: string
      readFailed: string
      strictRouteRetry: string
      refreshSub: string
      refreshSubHint: string
      tabNodes: string
      tabRules: string
      tabSwitch: string
      rulePlaceholder: string
      ruleVia: string
      rulesHint: string
      rulesEmpty: string
      ruleCatchAllBadge: string
      ruleCatchAllNote: string
      catchAllFix: string
      ruleMoveUp: string
      ruleMoveDown: string
      ruleProblem: (problem: string) => string
      ruleKinds: Record<string, string>
      transportOff: string
      transportSystem: string
      transportTun: string
      hostProxyTitle: string
      hostProxyDesc: string
      modeDirect: string
      modeSystem: string
      modeManual: string
      proxyUrlPlaceholder: string
      noProxyLabel: string
      noProxyPlaceholder: string
      hostRoutingTitle: string
      hostRoutingHint: string
      systemProxyDetected: (url: string) => string
      systemProxyNone: string
      vpnPluginSectionTitle: string
      viaProxy: string
      generatePac: string
      pacGenerated: string
      pacFailed: string
    }
    notifications: {
      title: string
      intro: string
      enableAll: string
      enableAllDesc: string
      focusedHint: string
      kinds: Record<
        'approval' | 'backgroundDone' | 'input' | 'turnDone' | 'turnError',
        { label: string; description: string }
      >
      test: string
      testTitle: string
      testBody: string
      testSent: string
      testUnsupported: string
      completionSoundTitle: string
      completionSoundDesc: string
      completionSoundPreview: string
    }
    sections: Record<string, string>
    /**
     * 每一格顶部那句人话（用户 12-07：设置里有的屏写了"这一屏是什么"，有的没有，
     * 收敛成一套）。键＝视图 id，与 `nav.*`／`sections.*` 同一套名字；值只讲
     * "这一屏能改什么、改完影响谁"。已经有专门字段存这句话的屏（外观 `intro`、
     * 网关 `intro`、通知 `intro`…）继续用原来那份，这里不抄第二份；缺的那几格
     * 才落在这里，四语齐全。
     */
    pageIntros: Record<string, string>
    /**
     * 分组标题：`settings.groups.<屏>.<组>`。
     *
     * 只有带 `groups` 声明的屏才用（记忆／语音／高级；声明在 `slot-registry.ts` 的
     * `props.groups`，别处不抄第二份）。四语都必须真有这几句——渲染器取不到就退化成
     * "这张卡不带抬头"，不会把键名印上屏；缺翻译由 `settings/memory/copy.test.ts` 拦下。
     */
    groups: Record<string, Record<string, string>>
    /**
     * 插件声明的设置块标题：`settings.pluginBlocks.<插件段 id>`。
     *
     * 12-09 起外脑这类「官方插件」不自己占一屏，而是折进宿主的某一组（`attachTo`
     * ＋ `group`）；那张卡的抬头是**插件自己**报上来的名字，宿主不写死。
     */
    pluginBlocks: Record<string, string>
    searchPlaceholder: Record<'about' | 'config' | 'gateway' | 'keys' | 'mcp' | 'sessions', string>
    modeOptions: Record<'light' | 'dark' | 'system', ModeOptionCopy>
    appearance: {
      title: string
      intro: string
      colorMode: string
      colorModeDesc: string
      /** One line per built-in theme, shown under its name in the theme grid. */
      themeDescriptions: {
        nous: string
        plobi: string
        midnight: string
        ember: string
        mono: string
        cyberpunk: string
        slate: string
      }
      toolViewTitle: string
      toolViewDesc: string
      uiScaleTitle: string
      uiScaleDesc: (percent: number) => string
      translucencyTitle: string
      translucencyDesc: string
      embedsTitle: string
      embedsDesc: string
      embedsAsk: string
      embedsAlways: string
      embedsOff: string
      embedsReset: (count: number) => string
      product: string
      productDesc: string
      technical: string
      technicalDesc: string
      themeTitle: string
      themeDesc: string
      /** The one search box above the theme grid: installed themes plus the marketplace. */
      themeSearchPlaceholder: string
      /** Shown when the search box filters every installed theme away. */
      noInstalledMatch: (query: string) => string
      installTitle: string
      installDesc: string
      installPlaceholder: string
      installButton: string
      installing: string
      installError: string
      installed: (name: string) => string
      removeTheme: string
      importedBadge: string
      pet: {
        title: string
        intro: string
        restartHint: string
        on: string
        off: string
        scaleTitle: string
        scaleDesc: string
        roamTitle: string
        roamDesc: string
        chooseTitle: string
        chooseDesc: string
        searchPlaceholder: string
        unreachable: string
        noMatch: (query: string) => string
        installedTag: string
        generatedTag: string
        countCapped: (cap: number, total: number) => string
        count: (n: number) => string
        uninstall: (name: string) => string
        delete: (name: string) => string
        deleteTitle: (name: string) => string
        deleteBody: string
        deleteConfirm: string
        rename: (name: string) => string
        renameTitle: string
        renamePlaceholder: string
        renameSave: string
        exportPet: (name: string) => string
        adoptFailed: (slug: string) => string
        uninstallFailed: (slug: string) => string
        renameFailed: (slug: string) => string
        exportFailed: (slug: string) => string
        noneAvailable: string
        turnOnFailed: string
        turnOffFailed: string
      }
    }
    fieldLabels: Record<string, string>
    fieldDescriptions: Record<string, string>
    about: {
      heading: string
      version: (value: string) => string
      versionUnavailable: string
      updates: string
      checkNow: string
      checking: string
      seeWhatsNew: string
      updateNow: string
      releaseNotes: string
      onLatest: string
      installing: string
      cantUpdate: string
      cantReach: string
      tapCheck: string
      updateReady: (count: number) => string
      updateReadyVersion: (version: string) => string
      upgradeTo: (version: string) => string
      downloadingUpdate: string
      lastChecked: (age: string) => string
      justNowSuffix: string
      automaticUpdates: string
      automaticUpdatesDesc: string
      branchCommit: (branch: string, commit: string) => string
      never: string
      justNow: string
      minAgo: (count: number) => string
      hoursAgo: (count: number) => string
      daysAgo: (count: number) => string
    }
    config: {
      none: string
      noneParen: string
      notSet: string
      commaSeparated: string
      loading: string
      emptyTitle: string
      emptyDesc: string
      failedLoad: string
      autosaveFailed: string
      imported: string
      invalidJson: string
    }
    credentials: {
      pasteKey: string
      pasteLabelKey: (label: string) => string
      optional: string
      enterValueFirst: string
      couldNotSave: string
      remove: string
      getKey: string
      saving: string
      // Live credential check (POST /api/env/probe)
      test: string
      testing: string
      testOk: string
      testRejected: string
      testUnreachable: string
      testSample: (sample: string) => string
    }
    envActions: {
      actionsFor: (label: string) => string
      credentialActions: string
      docs: string
      hideValue: string
      revealValue: string
      replace: string
      set: string
      clear: string
    }
    gateway: {
      loading: string
      unavailableTitle: string
      unavailableDesc: string
      title: string
      envOverride: string
      intro: string
      appliesTo: string
      allProfiles: string
      defaultConnection: string
      profileConnection: (profile: string) => string
      envOverrideTitle: string
      envOverrideDesc: string
      modeTitle: string
      localTitle: string
      localDesc: string
      remoteTitle: string
      remoteDesc: string
      remoteAuthHint: string
      cloudTitle: string
      cloudDesc: string
      cloudSignInTitle: string
      cloudSignIn: string
      cloudSignedIn: string
      cloudNeedsSignIn: string
      cloudSignedInDesc: string
      cloudAgentsTitle: string
      cloudOrgPickerTitle: string
      cloudOrgSelect: string
      cloudOrgChange: string
      cloudOrgRole: (role: string) => string
      cloudLoadingAgents: string
      cloudNoAgents: { before: string; linkText: string; after: string }
      cloudRefresh: string
      cloudConnect: string
      cloudConnecting: string
      cloudDiscoverFailed: string
      cloudConnectFailed: string
      cloudSignInFailed: string
      cloudSignedOutTitle: string
      cloudSignedOutMessage: string
      cloudConnectedTitle: string
      cloudConnectedPill: string
      cloudConnectedTo: (name: string) => string
      cloudAgentProvisioning: string
      cloudStatusLabel: (status: string) => string
      remoteUrlTitle: string
      remoteUrlDesc: string
      probing: string
      probeError: string
      signedIn: string
      signIn: string
      signOut: string
      signInWith: (provider: string) => string
      authTitle: string
      authSignedInPassword: string
      authSignedInOauth: string
      authNeedsPassword: string
      authNeedsOauth: (provider: string) => string
      tokenTitle: string
      tokenDesc: string
      existingToken: (value: string) => string
      savedToken: string
      pasteSessionToken: string
      testRemote: string
      saveForRestart: string
      saveAndReconnect: string
      diagnostics: string
      diagnosticsDesc: string
      openLogs: string
      incompleteTitle: string
      incompleteSignIn: string
      incompleteToken: string
      incompleteSignInTest: string
      incompleteTokenTest: string
      enterUrlFirst: string
      restartingTitle: string
      savedTitle: string
      restartingMessage: string
      savedMessage: string
      connectedTo: (baseUrl: string, version?: string) => string
      reachableTitle: string
      signedOutTitle: string
      signedOutMessage: string
      failedLoad: string
      signInFailed: string
      signOutFailed: string
      testFailed: string
      applyFailed: string
      saveFailed: string
    }
    keys: {
      loading: string
      failedLoad: string
      empty: string
    }
    mcp: {
      loading: string
      failedLoad: string
      nameRequiredTitle: string
      nameRequiredMessage: string
      objectRequired: string
      invalidJson: string
      saveFailed: string
      removeFailed: string
      gatewayUnavailableTitle: string
      gatewayUnavailableMessage: string
      reloadedTitle: string
      reloadedMessage: string
      reloadFailed: string
      savedTitle: string
      savedMessage: (name: string) => string
      newServer: string
      reload: string
      reloading: string
      emptyTitle: string
      emptyDesc: string
      disabled: string
      editServer: string
      name: string
      serverJson: string
      remove: string
      saveServer: string
      test: string
      testing: string
      testOk: (count: number) => string
      testFailed: string
      enableServer: (name: string) => string
      disableServer: (name: string) => string
      serverEnabled: (name: string) => string
      serverDisabled: (name: string) => string
      toggleFailed: (name: string) => string
      tabServers: string
      tabCatalog: string
      catalogLoading: string
      catalogLoadFailed: string
      catalogEmpty: string
      catalogInstalled: string
      catalogEnabled: string
      catalogNeedsInstall: string
      catalogInstall: string
      catalogInstalling: string
      catalogInstallStarted: (name: string) => string
      catalogInstallFailed: (name: string) => string
      catalogEnvPrompt: (name: string) => string
      catalogEnvRequired: string
      capabilitySummary: (tools: number, prompts: number, resources: number) => string
      statusConnecting: string
      statusNeedsAuth: string
      statusError: string
      statusOff: string
      allServers: string
      authenticatedTitle: string
      authenticatedMessage: (server: string, count: number) => string
      waitingForBrowser: string
      authenticate: string
      unsavedConnect: string
      enableTool: (tool: string) => string
      disableTool: (tool: string) => string
      noOutput: string
    }
    model: {
      loading: string
      appliesDesc: string
      provider: string
      model: string
      applying: string
      defaultsLabel: string
      reasoning: string
      reasoningOff: string
      defaultsFailed: string
      auxiliaryTitle: string
      resetAllToMain: string
      auxiliaryDesc: string
      setToMain: string
      change: string
      autoUseMain: string
      providerDefault: string
      fallbackTitle: string
      fallbackDesc: string
      fallbackEmpty: string
      fallbackAutoLabel: string
      fallbackAutoHint: string
      fallbackAdd: string
      fallbackMoveUp: string
      fallbackMoveDown: string
      fallbackRemove: string
      tasks: Record<string, AuxTaskCopy>
    }
    providers: {
      connectAccount: string
      haveApiKey: string
      intro: string
      connected: string
      collapse: string
      connectAnother: string
      otherProviders: string
      disconnect: string
      disconnectInTerminal: string
      removeConfirm: (provider: string) => string
      removeExternalGeneric: (provider: string) => string
      removeKeyManaged: (provider: string) => string
      removeTerminalConfirm: (provider: string, command: string) => string
      removeTerminalRunning: (provider: string) => string
      removedTitle: string
      removedMessage: (provider: string) => string
      failedRemove: (provider: string) => string
      noProviderKeys: string
      accountsNote: string
      apiKeysNote: string
      quotaRelaysNote: string
      quotaRelaysEmpty: string
      customTitle: string
      customNote: string
      customEmpty: string
      customAdd: string
      customName: string
      customNamePlaceholder: string
      customBaseUrl: string
      customApiKey: string
      customApiKeyPlaceholder: string
      customProtocol: string
      customDelete: string
      searchKeys: string
      noKeysMatch: string
      loading: string
      subscriptions: {
        title: string
        intro: string
        configure: string
        useQuota: string
        connecting: string
        disconnectConfirm: (provider: string) => string
        disconnectedToast: (provider: string) => string
        connectError: (provider: string) => string
        /** Answered-but-empty catalog: the gateway is not replying. */
        emptyTitle: string
        emptyIntro: string
        expectedConfigPath: (path: string) => string
        retry: string
        /** Fallback subtitle when an app has no entry in `cardIntros`. */
        cardIntroFallback: (name: string) => string
        /** app id (underscored) → subtitle, so all four locales carry their own copy. */
        cardIntros: Record<string, string>
        /** Hub state → human name, for badges and screen readers. */
        state: Record<string, string>
        /** Hub reason code → the sentence that explains a dark or unconfigured card. */
        reason: Record<string, string>
        setup: {
          title: (name: string) => string
          installBody: (name: string) => string
          installAction: string
          installing: string
          installFailed: (name: string) => string
          installMissingAfter: (name: string) => string
          installUnsupported: string
          downloadBody: (name: string) => string
          downloadAction: string
          manualBody: (name: string) => string
          recheckAction: string
          rechecking: string
          recheckMissing: (name: string) => string
          loginBody: (name: string, method: string) => string
          loginAction: string
          loginWaiting: string
          loginFailed: (name: string) => string
          loginUnsupported: (name: string) => string
          networkBody: string
          networkHint: string
          networkAction: string
          method: Record<string, string>
        }
      }
    }
    sessions: {
      loading: string
      maxMessagesTitle: string
      maxMessagesDesc: string
      maxMessagesUnlimited: string
      maxMessagesPlaceholder: string
      archivedTitle: string
      archivedIntro: string
      emptyArchivedTitle: string
      emptyArchivedDesc: string
      unarchive: string
      deletePermanently: string
      messages: (count: number) => string
      restored: string
      deleteConfirm: (title: string) => string
      defaultDirTitle: string
      defaultDirDesc: string
      defaultDirUpdated: string
      defaultsTo: (label: string) => string
      change: string
      choose: string
      clear: string
      notSet: string
      failedLoad: string
      unarchiveFailed: string
      deleteFailed: string
      updateDirFailed: string
      clearDirFailed: string
    }
    toolsets: {
      loadingConfig: string
      savedTitle: string
      savedMessage: (key: string) => string
      removedTitle: string
      removedMessage: (key: string) => string
      failedSave: (key: string) => string
      failedRemove: (key: string) => string
      failedReveal: (key: string) => string
      removeConfirm: (key: string) => string
      set: string
      notSet: string
      selectedTitle: string
      selectedMessage: (provider: string) => string
      failedSelect: (provider: string) => string
      failedLoad: string
      noProviderOptions: string
      noProviders: string
      ready: string
      nousIncluded: string
      noApiKeyRequired: string
      postSetupHint: (step: string) => string
      postSetupRun: string
      postSetupRunning: string
      postSetupStarting: string
      postSetupCompleteTitle: string
      postSetupCompleteMessage: (step: string) => string
      postSetupErrorTitle: string
      postSetupErrorMessage: (step: string) => string
      postSetupFailed: (step: string) => string
      loadingModels: string
      modelSectionTitle: string
      modelCount: (count: number) => string
      modelInUse: string
      modelDefault: string
      modelInactiveHint: string
      modelSelectedTitle: string
      modelSelectedMessage: (model: string) => string
      failedSelectModel: (model: string) => string
    }
    /**
     * The three uninstall choices, each with what it takes away and what it
     * leaves behind. The consequence line is what the user is really asking
     * about, so it is its own sentence rather than part of the description.
     */
    uninstall: {
      guiTitle: string
      guiDescription: string
      guiConsequence: string
      liteTitle: string
      liteDescription: string
      liteConsequence: string
      fullTitle: string
      fullDescription: string
      fullConsequence: string
      dangerZone: string
      checking: string
      confirmTitle: string
      confirmBody: (consequence: string) => string
      appPath: (path: string) => string
      yesUninstall: string
      uninstalling: string
      cancel: string
      sectionTitle: string
      sectionHint: string
      /** Fallback line when the uninstall bridge reports no reason of its own. */
      startFailed: string
    }
    /** The computer-use panel's per-OS notes and its waiting state. */
    computerUse: {
      linuxNote: string
      win32Note: string
      waitingApproval: string
      grantPermissions: string
      checkingStatus: string
      statusReadFailed: string
      requestFailed: string
      approveTitle: string
      approveMessage: string
      unsupported: (platform: string) => string
      installHint: string
      installHintGrant: string
      identityNote: string
      recheck: string
      granted: string
      notGranted: string
      unknown: string
      driverHealth: string
      ready: string
      notReady: string
      readyHint: string
      accessibilityLabel: string
      accessibilityHint: string
      screenLabel: string
      screenHint: string
    }
    /** The memory provider's connect link: the OAuth hand-off and its failure lines. */
    memory: {
      connect: string
      connectViaOauth: string
      reconnect: string
      apiKeySet: string
      oauthSet: string
      waitingConsent: string
      startFailed: string
      connectFailed: string
      timedOut: string
      connectionFailed: string
    }
  }

  skills: {
    tabSkills: string
    tabToolsets: string
    tabMcp: string
    tabHub: string
    tabVirtuosos: string
    all: string
    searchSkills: string
    searchToolsets: string
    refresh: string
    refreshing: string
    loading: string
    noSkillsTitle: string
    noSkillsDesc: string
    noToolsetsTitle: string
    noToolsetsDesc: string
    noDescription: string
    configured: string
    needsKeys: string
    toolsetsEnabled: (enabled: number, total: number) => string
    configureToolset: (label: string) => string
    toggleToolset: (label: string) => string
    skillsLoadFailed: string
    toolsetsRefreshFailed: string
    skillEnabled: string
    skillDisabled: string
    toolsetEnabled: string
    toolsetDisabled: string
    appliesToNewSessions: (name: string) => string
    failedToUpdate: (name: string) => string
    sortMostUsed: string
    sortAlpha: string
    sortMostUsedDesc: string
    sortLeastUsedAsc: string
    enableAll: string
    disableAll: string
    disableUnused: string
    bulkUpdated: (count: number) => string
    bulkNoChange: string
    usageCount: (count: number | string) => string
    provenance: Record<'agent' | 'bundled' | 'hub', string>
    emptyNoneFound: (noun: string) => string
    emptyNothingMatches: (query: string) => string
    emptyNoneAvailable: (noun: string) => string
    changesApplyNewSessions: string
    skillUpdated: string
    edit: string
    archive: string
    skillArchivedTitle: string
    skillArchivedMessage: string
    hub: {
      searchPlaceholder: string
      search: string
      searching: string
      connectingHubs: string
      connectedHubs: string
      featured: string
      landingHint: string
      noResults: string
      resultCount: (count: number, ms: number | null) => string
      timedOut: (sources: string) => string
      installed: string
      install: string
      installing: string
      uninstall: string
      uninstalling: string
      updateAll: string
      updating: string
      preview: string
      scan: string
      scanning: string
      close: string
      files: string
      noReadme: string
      trust: Record<string, string>
      verdictSafe: string
      verdictCaution: string
      verdictDangerous: string
      policyAllow: string
      policyAsk: string
      policyBlock: string
      findings: (count: number) => string
      noFindings: string
      installStarted: (name: string) => string
      uninstallStarted: (name: string) => string
      updateStarted: string
      actionFailed: string
      actionLog: string
      loadFailed: string
      previewFailed: string
      scanFailed: string
      searchFailed: string
    }
    /** 名手（临时专家）那一格：四类角色各自的能力开关与默认模型。 */
    virtuosos: {
      bulkUpdated: (count: number) => string
      emptyTitle: string
      loadFailed: string
      toggleCapability: (role: string, capability: string) => string
    }
  }

  diary: {
    title: string
    placeholder: string
    save: string
    saving: string
    saved: string
    savedWithCommit: (sha: string) => string
    unchanged: string
    unsaved: string
    loadFailed: string
    saveFailed: string
    prevDay: string
    nextDay: string
    today: string
    chars: (n: number) => string
    entries: string
    bold: string
    italic: string
    heading: string
    bulletList: string
    orderedList: string
    quote: string
    code: string
    undo: string
    redo: string
    notWritten: string
    captureTitle: string
    capturePlaceholder: string
    captureHint: string
    captureEnter: string
    merged: (n: number) => string
    mergedInto: (merged: string, saved: string) => string
  }
  surface: {
    title: string
    subtitle: (agents: number, ready: number) => string
    searchPlaceholder: string
    all: string
    loading: string
    loadFailed: string
    retry: string
    refresh: string
    emptyTitle: string
    emptyDesc: string
    noMatchTitle: string
    noMatchDesc: string
    readOnly: string
    updated: string
    outline: string
    /** 右栏那五块（Obsidian 的右栏工作区）。 */
    backlinks: string
    outgoingLinks: string
    tags: string
    properties: string
    bookmarks: string
    bookmark: string
    unbookmark: string
    /** 快速切换笔记（mod+o）。 */
    quickSwitch: string
    edit: string
    source: string
    preview: string
    save: string
    saving: string
    cancel: string
    newNote: string
    create: string
    saveFailed: string
    unsaved: string
    milestones: (done: number, total: number) => string
    workDir: string
    copyPath: string
    notBuilt: string
    notBuiltDesc: (filename: string) => string
    noHome: string
    noHomeDesc: string
    notReady: string
    notReadyDesc: string
    categories: Record<string, string>
    docs: Record<string, string>
    statuses: Record<string, string>
    agentLoadFailed: string
    emptyAgent: string
    noAgentSelected: string
    /** 档案入口（对话界面右上角那一枚图标）的名字。 */
    agentDossier: string
    /** 档案旁边那一枚「收件箱」图标的名字。 */
    pendingTickets: string
    pendingTicketsEmpty: string
    pendingTicketsFailed: string
    /** 档案卡片里那一段折叠的标题：属于这个 Agent 的笔记。 */
    notesSection: string
    /** 档案卡（对话卡右侧那条长卡）的分段标题。 */
    dossierStagesSection: string
    dossierProgressSection: string
    dossierNotesSection: string
    /** 现状那一段的小标题（档案本体里的 ``status``）。 */
    dossierStatusLabel: string
    /** 现状空着的时候说什么。 */
    dossierStatusEmpty: string
    /** 阶段空着的时候说什么。 */
    dossierStagesEmpty: string
    /** 目标那枚图标（进度条右上角）的名字。 */
    dossierGoalLabel: string
    /** 目标空着的时候说什么。 */
    dossierGoalEmpty: string
    /** 档案本体读不出来的时候说什么（不是「还没写」）。 */
    dossierProfileLoadFailed: string
    /** 按日清单空着的时候说什么（不是「读不到」，是「还没列」）。 */
    dossierTasksEmptyDesc: string
    /** 按日清单读不出来的时候说什么。 */
    dossierTasksLoadFailed: string
    /** 日期切换里「今天」那一颗。 */
    dossierToday: string
    /** 勾完之后标出是谁标的。 */
    dossierDoneByUser: string
    dossierDoneByAgent: string
    /** 图钉：把浮在对话上的那张卡钉成对话右侧的一列。 */
    dossierPin: string
    /** 图钉再按一次：取消固定，回到浮在对话上的那张卡。 */
    dossierUnpin: string
    /** 回顾块那行「更新于 某天」。 */
    dossierUpdatedAt: (date: string) => string
    /** 还没有更新记录时，回顾块那行说什么。 */
    dossierUpdatedAtUnknown: string
  }
  starmap: {
    title: string
    subtitle: (nodes: number, clusters: number) => string
    close: string
    refresh: string
    memory: string
    /** The legend in the bottom-left corner: what each dot means, and which end is older. */
    legendSkill: string
    legendMemory: string
    legendAge: string
    filterAll: string
    filterUsed: string
    filterLearned: string
    viewGraph: string
    loadFailed: string
    loading: string
    emptyTitle: string
    emptyDesc: string
    share: string
    shareHint: string
    shareTitle: string
    sharePlaceholder: string
    copy: string
    copied: string
    importMap: string
    importBtn: string
    importEmpty: string
    importSuccess: (nodes: number) => string
    importedBadge: string
    resetToMine: string
  }
  agents: {
    close: string
    nameLabel: string
    title: string
    subtitle: string
    emptyTitle: string
    emptyDesc: string
    running: string
    failed: string
    done: string
    streaming: string
    files: string
    moreFiles: (count: number) => string
    delegation: (index: number) => string
    workers: (count: number) => string
    workersActive: (count: number) => string
    agentsCount: (count: number) => string
    activeCount: (count: number) => string
    failedCount: (count: number) => string
    toolsCount: (count: number) => string
    filesCount: (count: number) => string
    updatedAgo: (age: string) => string
    ageNow: string
    ageSeconds: (seconds: number) => string
    ageMinutes: (minutes: number) => string
    ageHours: (hours: number) => string
    durationSeconds: (seconds: string) => string
    durationMinutes: (minutes: number, seconds: number) => string
    tokens: (value: number | string) => string
  }

  commandCenter: {
    close: string
    paletteTitle: string
    back: string
    searchPlaceholder: string
    goTo: string
    goToSession: string
    branches: string
    startInBranch: (branch: string) => string
    commandCenter: string
    appearance: string
    settings: string
    changeTheme: string
    changeColorMode: string
    pets: {
      title: string
      placeholder: string
      loading: string
      error: string
      staleBackend: string
      empty: string
      turnOff: string
      turnOn: string
      installed: string
      generatedTag: string
      adoptFailed: string
      toggleFailed: string
      noneAvailable: string
    }
    generatePet: {
      title: string
      placeholder: string
      promptHint: string
      readyHint: string
      generate: string
      generating: string
      retry: string
      hatch: string
      spawning: string
      hatching: string
      hatchingSub: string
      hatched: string
      hatchRow: (state: string, done: number, total: number) => string
      hatchComposing: string
      hatchSaving: string
      namePlaceholder: string
      staleBackend: string
      backgroundHint: string
      slowProviderHint: string
      remix: string
      remixConfirmTitle: string
      remixConfirmBody: string
      genericError: string
      /** The link that opens the reference-image picker under the prompt box. */
      addReference: string
      referenceImageTooLarge: string
      referenceImageInvalid: string
      adopt: string
      startOver: string
    }
    installTheme: {
      title: string
      pageTitle: string
      placeholder: string
      loading: string
      error: string
      empty: string
      install: string
      installing: string
      installed: string
      installs: (count: string) => string
    }
    settingsFields: string
    mcpServers: string
    archivedChats: string
    sections: Record<'maintenance' | 'sessions' | 'system' | 'usage', string>
    sectionDescriptions: Record<'maintenance' | 'sessions' | 'system' | 'usage', string>
    nav: Record<'newChat' | 'settings' | 'skills' | 'messaging' | 'artifacts', { title: string; detail: string }>
    sectionEntries: Record<'sessions' | 'system' | 'usage', { title: string; detail: string }>
    providerNavigate: string
    providerSessions: string
    refresh: string
    refreshing: string
    noResults: string
    pinSession: string
    unpinSession: string
    exportSession: string
    deleteSession: string
    noSessions: string
    gatewayRunning: string
    gatewayStopped: string
    plobiActiveSessions: (version: string, count: number) => string
    restartGateway: string
    gatewayRestartFailed: string
    updatePlobi: string
    actionRunning: string
    actionDone: string
    actionFailed: string
    actionStartedWaiting: string
    loadingStatus: string
    recentLogs: string
    noLogs: string
    days: (count: number) => string
    statSessions: string
    statApiCalls: string
    statTokens: string
    statCost: string
    actualCost: (cost: string) => string
    loadingUsage: string
    noUsage: (period: number) => string
    retry: string
    dailyTokens: string
    input: string
    output: string
    noDailyActivity: string
    topModels: string
    noModelUsage: string
    topSkills: string
    noSkillActivity: string
    actions: (count: string) => string
    logFile: string
    logLevel: string
    logSearchPlaceholder: string
    maintenance: {
      runOps: string
      doctor: string
      doctorDesc: string
      securityAudit: string
      securityAuditDesc: string
      backup: string
      backupDesc: string
      debugShare: string
      debugShareDesc: string
      debugShareRunning: string
      debugShareLinks: string
      debugShareFailed: string
      copyLink: string
      linkCopied: string
      curator: string
      curatorDesc: string
      curatorPaused: string
      curatorActive: string
      curatorDisabled: string
      curatorLastRun: (when: string) => string
      curatorNeverRan: string
      pause: string
      resume: string
      runNow: string
      memoryData: string
      memoryDataDesc: string
      memoryProvider: (name: string) => string
      builtinMemory: string
      memoryFile: string
      userFile: string
      bytes: (size: string) => string
      empty: string
      resetMemory: string
      resetUser: string
      resetAll: string
      resetConfirm: (target: string) => string
      resetDone: (files: string) => string
      resetFailed: string
      actionStarted: (name: string) => string
      actionFailed: (name: string) => string
      running: string
      viewLog: string
    }
  }

  messaging: {
    search: string
    loading: string
    loadFailed: string
    states: Record<string, string>
    unknown: string
    hintPendingRestart: string
    hintGatewayStopped: string
    credentialsSet: string
    needsSetup: string
    gatewayStopped: string
    getCredentials: string
    openSetupGuide: string
    required: string
    recommended: string
    advanced: (count: number) => string
    noTokenNeeded: string
    enabled: string
    disabled: string
    unsavedChanges: string
    saving: string
    saveChanges: string
    saved: string
    replaceValue: string
    openDocs: string
    clearField: (key: string) => string
    enableAria: (name: string) => string
    disableAria: (name: string) => string
    platformEnabled: (name: string) => string
    platformDisabled: (name: string) => string
    restartToApply: string
    setupSaved: (name: string) => string
    restartToReconnect: string
    keyCleared: (key: string) => string
    setupUpdated: (name: string) => string
    failedUpdate: (name: string) => string
    failedSave: (name: string) => string
    failedClear: (key: string) => string
    fieldCopy: Record<string, { label?: string; help?: string; placeholder?: string }>
    platformIntro: Record<string, string>
  }

  mindPending: {
    label: string
    count: (count: number) => string
    open: string
    title: string
    desc: string
    approve: string
    reject: string
    empty: string
    expired: string
    gateOff: string
    failed: string
  }
  agenda: {
    close: string
    title: string
    loading: string
    loadFailed: string
    count: (count: number) => string
    pendingCount: (count: number) => string
    today: string
    tomorrow: string
    /**
     * WP-AGENDA-VIEW slice 1: the Monday-anchored week row. `days` is Monday-first and
     * exactly seven entries — the same D2 the phone side implements (`service/WeekView.ets`).
     * `conflictsUnknown` is what a day with no `/api/agenda/day` snapshot must say; showing
     * `noConflicts` there would be a lie (conflicts come from the backend, never from us).
     */
    week: {
      conflicts: (count: number) => string
      conflictsUnknown: string
      count: (count: number) => string
      dayCount: (count: number) => string
      days: readonly string[]
      label: string
      nextWeek: string
      noConflicts: string
      past: string
      pending: (count: number) => string
      prevWeek: string
      range: (from: string, to: string) => string
      thisWeek: string
      today: string
    }
    /** 用户 10-22 / 10-23：日历四态（年/月/周/日），仿鸿蒙日历。 */
    calendar: {
      modes: Record<'year' | 'month' | 'week' | 'day', string>
      today: string
      prev: string
      next: string
      more: (count: number) => string
      noEvents: string
      allDay: string
    }
    emptyTitle: string
    newEvent: string
    edit: string
    editTitle: string
    createTitle: string
    titleField: string
    titlePlaceholder: string
    titleTimeRequired: string
    startLabel: string
    kindLabel: string
    sourceLabel: string
    changeLabel: string
    evidenceLabel: string
    /** R-009/R-020: end time is first-class; absent → say so, never guess. */
    endLabel: string
    noEnd: string
    /** WP-DAY-FACE: validation message when the end is set but before start. */
    endBeforeStart: string
    /** WP-DAY-FACE: field labels / placeholders the editor now needs. */
    locationLabel: string
    locationPlaceholder: string
    notesLabel: string
    notesPlaceholder: string
    /** 用户 10-23：具体安排（可勾选清单）与附件。 */
    detailsLabel: string
    detailPlaceholder: string
    addDetail: string
    attachmentsLabel: string
    addAttachment: string
    noAttachments: string
    openAttachment: string
    removeAttachment: string
    attachmentAdded: string
    attachmentRemoved: string
    attachmentFailed: string
    /** WP-DAY-FACE: quiet banner when `/api/agenda/day` is unavailable. */
    rhythmOff: string
    /** Who said it (evidence.sender); absent → `unknown`. */
    senderLabel: string
    unknown: string
    confirm: string
    dismiss: string
    confirmed: string
    dismissed: string
    complete: string
    uncomplete: string
    acked: string
    unacked: string
    donePill: string
    deleted: string
    actionFailed: string
    statuses: Record<string, string>
    kinds: Record<string, string>
    sources: Record<string, string>
    collect: {
      title: string
      entry: string
      loadingShort: string
      notStartedShort: string
      activeShort: string
      notStartedTitle: string
      notStartedDesc: string
      backlogTitle: string
      finishReview: string
      pendingTitle: string
      pendingEmptyTitle: string
      pendingEmptyDesc: string
      collect: string
      exclude: string
      modeKnown: string
      modeExcluded: string
      loadFailed: string
      retry: string
      /** R-021 (裁定 23): review list split 私聊 / 群聊 / 公众号. */
      sectionDirect: string
      sectionGroups: string
      sectionOfficial: string
      excludeAllPendingOfficial: string
      /** WP-COLLECT-WIN 的界面那半边：`GET /api/collect/sources` 的第一批消费方。 */
      liveness: {
        ageDays: (count: number) => string
        failed: string
        live: string
        never: string
        noName: string
        noStore: string
        stale: string
        switchOff: string
        title: string
        unknown: string
      }
    }
    /** WP-ICS-BOARD (裁定 29.3): `.ics` timetable import, preview → confirm. */
    timetable: {
      courseCount: (count: number, courses: number) => string
      empty: string
      entry: string
      filterName: string
      import: string
      importFailed: string
      imported: (count: number) => string
      importedMeta: (name: string, count: number) => string
      loadFailed: string
      reading: string
      span: (first: string, last: string) => string
    }
  }
  console: {
    /** R-012 sidebar agent taxonomy (PROJECTS / BUTLER / EVENTS / RESEARCH). */
    agentCategories: Record<string, string>
    agentsTitle: string
    enteringAgent: (name: string) => string
    agentEnterNoOverview: string
    agentEnterSpawnFailed: string
    agentEnterBindFailed: string
    agentEnterNeutral: string
    /** 左栏每个 Agent 行旁边的「三个点」（2026-10-21）。 */
    agentMenuMore: string
    agentMenuMoreFor: (name: string) => string
    agentMenuOpen: string
    agentMenuCopyId: string
    agentMenuCopied: string
    agentMenuCopyFailed: string
    agentMenuArchive: string
    agentMenuArchiveConfirmTitle: string
    agentMenuArchiveConfirmBody: string
    agentMenuArchiveCancel: string
    agentMenuArchiveConfirmAction: string
    agentMenuArchived: string
    agentMenuArchiveFailed: string
    agentMenuDelete: string
    agentMenuDeleteConfirmTitle: string
    agentMenuDeleteConfirmBody: string
    agentMenuDeleteConfirmAction: string
    agentMenuDeleted: string
    agentMenuDeleteFailed: string
    agentMenuEdit: string
    agentEditTitle: string
    agentEditBody: string
    agentEditNameLabel: string
    agentEditAppearanceLabel: string
    agentEditAppearanceClear: string
    agentEditPreviewLabel: string
    agentEditPathsLabel: string
    agentEditPathsEmpty: string
    agentEditPathPrimary: string
    agentEditPathRemove: string
    agentEditPathAdd: string
    agentEditSave: string
    agentEditSaving: string
    agentEditCancel: string
    agentEditSaved: string
    agentEditFailed: string
    agentEditIdentityChange: string
    agentEditRenameTitle: string
    agentEditRenameBody: string
    agentEditRenameConfirm: string
    agentEditRenameCancel: string
    agentEditRenamed: string
    agentEditRenameFailed: string
    chatEmptyHint: string
    agentsLoading: string
    agentsLoadFailed: string
    agentsEmptyTitle: string
    agentsEmptyDesc: string
    /** 左栏中段那枚来回切换的两个名词（用户 11-01）：名单 / 外包。 */
    tabAgents: string
    tabOutsourced: string
    /**
     * 主区那张「外面的对话」卡片的抬头（用户 11-01：不再用弹窗）：
     * 返回、以及外部会话那枚「⋯」（重命名 / 归档 / 删除）。
     */
    conversationBack: string
    conversationActions: string
    /** 点进一个 首席 时左栏那一格：它把活外包给了谁（WP-L2-OUTSOURCE-ENTRY ③）。 */
    offloadsTitle: string
    offloadsLoading: string
    offloadsEmpty: string
    offloadsReply: string
    ticketApprove: string
    inboxAccept: string
    inboxReject: string
    inboxComment: string
    inboxCommentSubmit: string
    inboxCommentHint: string
    inboxLessonApprove: string
    inboxLessonReject: string
    inboxLessonRevoke: string
    inboxStateWaiting: string
    inboxStateReady: string
    inboxStateBlocked: string
    inboxStateFailed: string
    inboxStateDropped: string
    ticketIgnore: string
    ticketRevoke: string
    ticketScope: string
    ticketPolicy: string
    offloadsCredits: string
    externalSessionsLoading: string
    externalSessionsEmpty: string
    externalSessionsLoadFailed: string
    externalSessionsNoMessages: string
    externalSessionsInput: string
    externalSessionsSend: string
    externalSessionsSending: string
    externalSessionsSendFailed: string
    externalSessionsShowUnknown: string
    externalSessionsHideUnknown: string
    externalSessionsReadOnly: string
    externalSessionsRelated: string
    externalSessionsArchived: string
    virtuososTitle: string
    virtuososRunning: string
    virtuososEmpty: string
    /** 名册上点了但这一类角色还没被派过活（卡片里那句说明）。 */
    virtuososIdleHint: string
    /** 同一处空态的标题行；说明仍用 `virtuososIdleHint`。 */
    virtuososIdleTitle: string
    /** 专家卡片底部那条：这个专家派出去时用哪个模型。 */
    virtuosoModelHint: string
    /** 模型清单没取到 / 一个模型都没有时，那颗胶囊的说明。 */
    virtuosoModelEmpty: string
    /** 没给这个角色单独配模型时显示的那一颗（＝继承父 Agent）。 */
    virtuosoModelFollow: string
    virtuososLoading: string
    virtuososLoadFailed: string
    virtuososLog: string
    virtuosoRoleFile: string
    virtuosoRoleBrowser: string
    virtuosoRoleSoftware: string
    virtuosoRoleComputer: string
    externalSessionsRename: string
    externalSessionsSave: string
    externalSessionsCancel: string
    // 改名写回（11-22）：改名框里先说清会不会同步到对方软件自己那边。
    externalSessionsRenameSync: string
    externalSessionsRenameLocalOnly: string
    externalSessionsRenameFailed: string
    externalSessionsTitleLocalOnly: string
    externalSessionsArchive: string
    externalSessionsUnarchive: string
    externalSessionsDelete: string
    externalSessionsDeleteConfirm: string
    externalSessionsDeleted: string
    externalSessionsRestore: string
    /** 人工判一条外部会话跟这个 Agent 有没有关系（用户 11-04：勾/叉就在那一行上）。 */
    externalSessionsMarkRelated: string
    externalSessionsMarkUnrelated: string
    offloadsLoadFailed: string
    offloadsNoArtifact: string
    offloadsOpenFailed: string
    offloadsReveal: string
    offloadsCostUnknown: string
  offloadsWaitingPermission: string
  offloadsWaitingAnswer: string
  offloadsWaitingTurn: string
    offloadsJump: string
    offloadsJumpFailed: string
    offloadsSessionId: string
    newAgent: string
    newAgentLabel: string
    /**
     * WP-AGENT-CREATE-UPGRADE（用户 10-16「新建 Agent 的弹窗这么简陋呀」）：
     * 弹窗顶部一句话说清 Agent 是什么——原来只有标题。
     */
    newAgentDesc: string
    /**
     * 2026-11-16（i18n 定名刀）：中文名是显示名，机器键（agent_id）从英文名来。
     * 所以新建弹窗里是两个框：中文名 + 英文名（后端预填，用户可改）。
     */
    newAgentEnglishLabel: string
    retranslateLabel: string
    /** 英文名框下面那行说明：它会变成什么，以及左栏显示什么。 */
    newAgentEnglishHelp: string
    newAgentI18nToggleLabel: string
    newAgentAdvancedLabel: string
    newAgentCustomIdLabel: string
    newAgentCustomIdPlaceholder: string
    newAgentCustomIdHelp: string
    newAgentCustomColorLabel: string
    newAgentMoreIconsLabel: string
    newAgentIconSearchPlaceholder: string
    newAgentIconEmpty: string
    /** Label for the optional user-defined group input in the new-agent dialog. */
    newAgentCategoryLabel: string
    /** WP-STUDIO (裁定 36.1): workspace folder picker in the new-agent dialog. */
    newAgentFolderLabel: string
    newAgentFolderPick: string
    newAgentFolderPlaceholder: string
    /**
     * WP-AGENT-CREATE-UPGRADE（用户 10-16「一个 Agent 肯定也要可以添加多个
     * 文件夹」）：多文件夹清单的标签/按钮/主文件夹徽章与说明。
     */
    newAgentFoldersLabel: string
    newAgentFolderAdd: string
    newAgentFolderRemove: string
    newAgentFolderPrimary: string
    newAgentFolderPrimaryHint: string
    /** WP-CREATE-CAT: hint shown when the `events` category is selected (blocked for now). */
    /**
     * WP-AGENT-CREATE-UPGRADE（用户 10-16「之前底座还可以选择图标和颜色。
     * 我觉得很可爱」）：图标与颜色选择器的标签/图标标签/颜色标签/提示。
     */
    newAgentAppearanceLabel: string
    newAgentAppearanceHint: string
    newAgentIconLabel: string
    newAgentColorLabel: string
    newAgentAppearanceClear: string
    chiefSecretary: string
    backToSecretary: string
    /** R-015: the single persistent conductor main-thread session, pinned above the lists. */
    mainlineSession: string
    /** R-015: drawer for manually-created bypass (non-mainline) 指挥 sessions. */
    bypassSessions: string
    collapseRail: string
    expandRail: string
    agentStatuses: Record<string, string>
    quotaTitle: string
    quotaUsed: (used: number, limit: number) => string
    quotaUnits: Record<string, string>
    pendingCard: {
      number: (seq: number) => string
      oldValue: string
      source: (source: string, snippet: string) => string
      confirm: string
      dismiss: string
    }
    chat: {
      composerPlaceholder: string
      send: string
      cancel: string
      slashHint: (command: string, description: string) => string
      cardInvalid: string
      cardConfirmed: string
      cardDismissed: string
      cardFailed: string
    }
    timeline: {
      title: string
      today: string
      tomorrow: string
      emptyTitle: string
      emptyDesc: string
      expand: string
      addEvent: string
      addTitle: string
      addTitlePlaceholder: string
      addStart: string
      addSubmit: string
      addCancel: string
      pending: string
      loadFailed: string
      retry: string
    }
    /** WP-MIND-NOTES-VIEW: the brain's notes belonging to the current agent. */
    notes: {
      title: string
      viewSchedule: string
      viewNotes: string
      loading: string
      /** Brain unreachable or MIND_ROOT unset — shown instead of an empty list. */
      brainUnreachable: string
      emptyTitle: string
      /** Big-card empty state (the shape the user asked for): how to make notes appear. */
      emptyHowToTitle: string
      emptyHowToBody: (agent: string) => string
      scanned: (n: number) => string
      truncated: (n: number) => string
      unknownBelongs: (names: string) => string
    },
    /** U4 S2 首席 workbench (route /agent/:id, spec §6). */
    supervisor: {
      title: string
      loading: string
      loadFailed: string
      retry: string
      statuses: Record<string, string>
      model: string
      session: string
      todayTokens: string
      todayCost: string
      count: (n: number) => string
      cost: (usd: number) => string
      subagents: string
      outsourced: string
      context: string
      memory: string
      backToConsole: string
      workLogTitle: (subagent: string) => string
      logLoading: string
      logFailed: string
      logEmpty: string
      openFailed: string
      views: {
        artifacts: string
        board: string
        files: string
      }
      chat: {
        composerPlaceholder: string
        send: string
        cancel: string
        slashHint: (command: string, description: string) => string
      }
      filesEmpty: string
      boardEmpty: string
      artifactsEmpty: string
    }
  }
  cron: {
    close: string
    title: string
    count: (count: number) => string
    search: string
    loading: string
    states: Record<string, string>
    deliveryLabels: Record<string, string>
    scheduleLabels: Record<string, string>
    scheduleHints: Record<string, string>
    days: Record<string, string>
    dayFallback: (value: string) => string
    everyDayAt: (time: string) => string
    weekdaysAt: (time: string) => string
    everyDayOfWeekAt: (day: string, time: string) => string
    monthlyOnDayAt: (dayOfMonth: string, time: string) => string
    topOfHour: string
    everyHourAt: (minute: string) => string
    newCron: string
    emptyDescNew: string
    emptyDescSearch: string
    emptyTitleNew: string
    emptyTitleSearch: string
    last: string
    next: string
    noRuns: string
    manage: string
    showRuns: string
    hideRuns: string
    runHistory: string
    actionsFor: (title: string) => string
    actionsTitle: string
    resume: string
    pause: string
    resumeTitle: string
    pauseTitle: string
    triggerNow: string
    stopRun: string
    lastErrorTitle: string
    stopRequested: string
    failedStop: string
    missedPolicyLabel: string
    missedCatchUp: string
    missedSkip: string
    modeAgent: string
    modeScript: string
    scriptLabel: string
    scriptPlaceholder: string
    scriptExistingPlaceholder: string
    scriptContentLabel: string
    scriptContentPlaceholder: string
    scriptRequired: string
    scriptBadge: string
    catchUpLabel: string
    catchUpHint: string
    graceLabel: string
    gracePlaceholder: string
    graceHint: string
    edit: string
    deleteTitle: string
    deleteDescPrefix: string
    deleteDescSuffix: string
    deleting: string
    resumed: string
    paused: string
    triggered: string
    deleted: string
    created: string
    updated: string
    failedLoad: string
    failedUpdate: string
    failedTrigger: string
    failedDelete: string
    failedSave: string
    editTitle: string
    createTitle: string
    editDesc: string
    createDesc: string
    nameLabel: string
    namePlaceholder: string
    promptLabel: string
    promptPlaceholder: string
    frequencyLabel: string
    deliverLabel: string
    recipientLabel: string
    recipientNone: string
    recipientHint: string
    recipientNotInRoster: string
    recipientRowLabel: string
    recipientRowUnset: string
    deliveredRowLabel: string
    customScheduleLabel: string
    customPlaceholder: string
    customHint: string
    optional: string
    promptScheduleRequired: string
    saveChanges: string
    createAction: string
  }

  artifacts: {
    search: string
    refresh: string
    refreshing: string
    indexing: string
    tabAll: string
    tabImages: string
    tabFiles: string
    tabLinks: string
    noArtifactsTitle: string
    noArtifactsDesc: string
    failedLoad: string
    openFailed: string
    itemsImage: string
    itemsLink: string
    itemsFile: string
    itemsGeneric: string
    zero: string
    rangeOf: (start: number, end: number, total: number) => string
    goToPage: (itemLabel: string, page: number) => string
    colTitleLink: string
    colTitleFile: string
    colTitleDefault: string
    colLocationLink: string
    colLocationFile: string
    colLocationDefault: string
    colSession: string
    kindImage: string
    kindFile: string
    kindLink: string
    chat: string
    copyUrl: string
    copyPath: string
  }

  sidebar: {
    nav: Record<string, string>
    searchPlaceholder: string
    noMatch: (query: string) => string
    results: string
    pinned: string
    sessions: string
    cronJobs: string
    noProject: string
    noSessions: string
    projects: {
      sectionLabel: string
      newButton: string
      createTitle: string
      createDesc: string
      renameTitle: string
      addFolderTitle: string
      namePlaceholder: string
      foldersLabel: string
      ideaLabel: string
      ideaPlaceholder: string
      ideaGenerate: string
      ideaGenerating: string
      ideaShuffle: string
      noFolders: string
      addFolder: string
      locationLabel: string
      thisDevice: string
      devicePathLabel: string
      devicePathHint: string
      noMountedDevices: string
      addFromDevice: string
      loadingDevices: string
      pickDevice: string
      primaryBadge: string
      removeFolder: string
      create: string
      menu: string
      menuRename: string
      menuAppearance: string
      noColor: string
      menuAddFolder: string
      menuSetActive: string
      menuDelete: string
      reveal: string
      copyPath: string
      removeFromSidebar: string
      createFailed: string
      staleBackend: string
      deleteConfirm: string
      startWork: string
      newWorktreeTitle: string
      newWorktreeDesc: string
      branchPlaceholder: string
      startWorkFailed: string
      convertBranch: string
      convertBranchTitle: string
      convertBranchDesc: string
      convertBranchPlaceholder: string
      convertBranchInstead: string
      branchOpenExisting: string
      branchSwitchHome: string
      branchCreateWorktree: string
      branchesLoading: string
      noBranches: string
      removeWorktree: string
      removeWorktreeFailed: string
      removeWorktreeConfirm: string
      removeWorktreeDirty: string
      forceRemove: string
      enter: (label: string) => string
      reorder: (label: string) => string
      toggle: (label: string) => string
      back: string
    }
    newSessionIn: (label: string) => string
    showMoreIn: (count: number, label: string) => string
    loading: string
    loadMore: string
    loadCount: (step: number) => string
    row: {
      pin: string
      unpin: string
      copyId: string
      export: string
      branchFrom: string
      rename: string
      archive: string
      newWindow: string
      copyIdFailed: string
      actionsFor: (title: string) => string
      sessionActions: string
      sessionRunning: string
      needsInput: string
      waitingForAnswer: string
      handoffOrigin: (platform: string) => string
      renamed: string
      renameFailed: string
      renameTitle: string
      renameDesc: string
      untitledPlaceholder: string
      ageNow: string
      ageDay: string
      ageHour: string
      ageMin: string
    }
  }

  composer: {
    message: string
    permission: {
      label: string
      ask: string
      askDetail: string
      auto: string
      autoDetail: string
      full: string
      fullDetail: string
      failed: string
    }
    footer: { local: string; remote: string; context: string; openFolder: string; remoteFolder: string }
    placeholderStarting: string
    placeholderReconnecting: string
    placeholderFollowUp: string
    secretaryL1Placeholder: string
    secretaryL2Placeholder: (name: string) => string
    newSessionPlaceholders: readonly string[]
    followUpPlaceholders: readonly string[]
    startVoice: string
    queueMessage: string
    steer: string
    stop: string
    send: string
    speaking: string
    transcribing: string
    thinking: string
    muted: string
    listening: string
    muteMic: string
    unmuteMic: string
    stopListening: string
    stopShort: string
    endConversation: string
    endShort: string
    stopDictation: string
    transcribingDictation: string
    voiceDictation: string
    speakReplies: string
    stopSpeakingReplies: string
    lookupLoading: string
    lookupNoMatches: string
    lookupTry: string
    lookupOr: string
    commonCommands: string
    hotkeys: string
    helpFooter: string
    commandDescs: Record<string, string>
    hotkeyDescs: Record<string, string>
    attachUrlTitle: string
    attachUrlDesc: string
    urlPlaceholder: string
    urlHintPre: string
    attach: string
    queued: (count: number) => string
    attachmentOnly: string
    emptyTurn: string
    attachments: (count: number) => string
    editingInComposer: string
    editingQueuedInComposer: string
    queueEdit: string
    queueSendNext: string
    queueSend: string
    queueDelete: string
    queueStuckTitle: string
    queueStuckBody: string
    queueUnavailableTitle: string
    queueUnavailableBody: string
    queueUnavailableDetail: string
    queueServerLabel: (depth: number, max: number) => string
    queueServerDetail: string
    /** 底座队列里的第 N 条（N 为底座给的运行位次）+ 预览。 */
    queueServerEntry: (position: number, preview: string) => string
    /** 用户刚发的那条落在第几位，共几条待发。 */
    queueServerSelfPosition: (position: number, depth: number) => string
    /** 本地待发列表里的位次（续在底座那几条之后）。 */
    queueLocalPosition: (position: number) => string
    queueHasRoomTitle: string
    queueHasRoomBody: (max: number) => string
    queueClearedTitle: string
    queueClearedBody: (count: number) => string
    queueRestoredTitle: string
    queueRestoredBody: (count: number) => string
    previewUnavailable: string
    previewLabel: (label: string) => string
    couldNotPreview: (label: string) => string
    removeAttachment: (label: string) => string
    dictating: string
    preparingAudio: string
    speakingResponse: string
    readingAloud: string
    themeSuggestions: string
    noMatchingThemes: string
    themeTryPre: string
    themeTryPost: string
    attachLabel: string
    files: string
    folder: string
    images: string
    pasteImage: string
    url: string
    promptSnippets: string
    tipPre: string
    tipPost: string
    snippetsTitle: string
    snippetsDesc: string
    snippets: Record<string, { label: string; description: string; text: string }>
    dropFiles: string
    dropSession: string
  }

  statusStack: {
    agents: string
    background: (count: number) => string
    subagents: (count: number) => string
    todos: (done: number, total: number) => string
    running: string
    stop: string
    dismiss: string
    exit: (code: number) => string
    coding: {
      title: string
      noBranch: string
      detached: string
      clean: string
      changed: (count: number) => string
      ahead: (count: number) => string
      behind: (count: number) => string
      review: string
      close: string
      openChanges: string
      openFile: string
      stage: string
      unstage: string
      stageAll: string
      viewAsTree: string
      viewAsList: string
      revert: string
      revertAll: string
      revertConfirm: string
      revertAllConfirm: string
      staged: string
      noChanges: string
      notRepo: string
      noDiff: string
      scopeUncommitted: string
      scopeBranch: string
      scopeLastTurn: string
      commit: string
      commitAndPush: string
      commitPlaceholder: string
      generateCommitMessage: string
      stopGenerating: string
      createPr: string
      openPr: string
      ghMissing: string
      agentShip: string
      agentShipPrompt: string
      newBranch: string
      branchOffFrom: (base: string) => string
      switchTo: (branch: string) => string
      switchFailed: (branch: string) => string
      worktrees: string
    }
  }

  updates: {
    stages: Record<string, string>
    checking: string
    checkFailedTitle: string
    tryAgain: string
    notAvailableTitle: string
    unsupportedMessage: string
    connectionRetry: string
    latestBody: string
    latestBodyBackend: string
    allSetTitle: string
    availableTitle: string
    availableBody: string
    availableTitleBackend: string
    availableBodyBackend: string
    availableBodyNoChangelog: string
    updateNow: string
    maybeLater: string
    moreChanges: (count: number) => string
    manualTitle: string
    manualBody: string
    manualPickedUp: string
    /** GUI/backend skew (#45205): backend updated but the running desktop app
     *  package (AppImage/.deb/.rpm) was not changed and must be reinstalled. */
    guiSkewTitle: string
    guiSkewBody: string
    copy: string
    copied: string
    done: string
    applyingBody: string
    applyingBodyBackend: string
    applyingClose: string
    /** 进度长时间没有回传时的提示（替换原先硬编码的中英混排调试语）。 */
    applyingStale: string
    /** 「详情」折叠标签，展开后才是原始日志行。 */
    applyingDetail: string
    errorTitle: string
    errorBody: string
    notNow: string
    applyStatus: {
      preparing: string
      pulling: string
      restarting: string
      notAvailable: string
      failed: string
      noReturn: string
    }
  }

  install: {
    stageStates: Record<string, string>
    oneTimeTitle: string
    unsupportedDesc: (platform: string) => string
    installCommand: string
    copyCommand: string
    viewDocs: string
    installTo: string
    retryAfterRun: string
    failedTitle: string
    settingUpTitle: string
    finishingTitle: string
    failedDesc: string
    activeDesc: string
    progress: (completed: number, total: number) => string
    currentStage: (stage: string) => string
    fetchingManifest: string
    error: string
    hideOutput: string
    showOutput: string
    lines: (count: number) => string
    noOutput: string
    cancelling: string
    cancelInstall: string
    transcriptSaved: string
    copiedOutput: string
    copyOutput: string
    reloadRetry: string
  }

  onboarding: {
    firstRun: {
      configureLabel: string
      toggleLabel: string
      welcomeTitle: string
      welcomeDesc: string
      preparing: string
      setupTitle: string
      setupDesc: string
      languageGroup: string
      themeLabel: string
      modeLabel: string
      themeLight: string
      themeDark: string
      themeSystem: string
      cardsTitle: string
      cardsDescAccounts: string
      cardsDescKeys: string
      cardsDescSubscriptions: string
      cardsCount: string
      profileTitle: string
      profileDesc: string
      profilePurpose: string
      /** 用途那一题的**选项**（Qoder 那一路：芯片单选，不是空框）。 */
      profilePurposes: Array<{ id: string; label: string }>
      profileDomain: string
      profileDomains: Array<{ id: string; label: string }>
      agentNameTitle: string
      agentNameDesc: string
      agentNamePlaceholder: string
      agentNamePersonality: string
      agentNamePersonalityPlaceholder: string
      userTitleTitle: string
      userTitleDesc: string
      userTitlePlaceholder: string
      doneTitle: string
      doneDesc: string
      back: string
      next: string
      skip: string
      finish: string
    }
    headerTitle: string
    headerDesc: string
    preparingInstall: string
    starting: string
    lookingUpProviders: string
    collapse: string
    otherProviders: string
    haveApiKey: string
    chooseLater: string
    recommended: string
    connected: string
    featuredPitch: string
    importExisting: string
    importExistingPitch: string
    importExistingRunning: string
    importExistingDone: string
    importExistingNothing: string
    importExistingFailed: string
    importExistingNoSubscription: string
    openRouterPitch: string
    apiKeyOptions: Record<string, { short: string; description: string }>
    backToSignIn: string
    getKey: string
    replaceCurrent: string
    pasteApiKey: string
    localApiKeyPlaceholder: string
    couldNotSave: string
    connecting: string
    update: string
    flowSubtitles: Record<string, string>
    startingSignIn: (provider: string) => string
    verifyingCode: (provider: string) => string
    connectedProvider: (provider: string) => string
    connectedPicking: (provider: string) => string
    signInFailed: string
    pickDifferentProvider: string
    signInWith: (provider: string) => string
    openedBrowser: (provider: string) => string
    authorizeThere: string
    copyAuthCode: string
    pasteAuthCode: string
    reopenAuthPage: string
    autoBrowser: (provider: string) => string
    reopenSignInPage: string
    waitingAuthorize: string
    externalPending: (provider: string) => string
    signedIn: string
    deviceCodeOpened: (provider: string) => string
    reopenVerification: string
    copy: string
    defaultModel: string
    freeTier: string
    pro: string
    free: string
    price: (input: string, output: string) => string
    change: string
    startChatting: string
    docs: (provider: string) => string
  }

  modelPicker: {
    title: string
    current: string
    unknown: string
    search: string
    noModels: string
    addProvider: string
    loadFailed: string
    noAuthenticatedProviders: string
    pro: string
    proNeedsSubscription: string
    free: string
    freeTier: string
    priceTitle: string
  }

  modelVisibility: {
    title: string
    search: string
    noAuthenticatedProviders: string
    addProvider: string
  }

  shell: {
    windowControls: string
    paneControls: string
    appControls: string
    modelMenu: {
      search: string
      noModels: string
      editModels: string
      refreshModels: string
      fast: string
      medium: string
    }
    modelOptions: {
      noOptions: string
      options: string
      thinking: string
      fast: string
      effort: string
      minimal: string
      low: string
      medium: string
      high: string
      max: string
      updateFailed: string
      fastFailed: string
    }
    gatewayMenu: {
      gateway: string
      connected: string
      connecting: string
      offline: string
      inferenceReady: string
      inferenceNotReady: string
      checkingInference: string
      disconnected: string
      openSystem: string
      connection: (label: string) => string
      recentActivity: string
      viewAllLogs: string
      messagingPlatforms: string
    }
    statusbar: {
      unknown: string
      restart: string
      update: string
      updateInProgress: string
      commitsBehind: (count: number, branch: string) => string
      desktopVersion: (version: string) => string
      backendVersion: (version: string) => string
      clientLabel: (version: string) => string
      backendLabel: (version: string) => string
      commit: (sha: string) => string
      branch: (branch: string) => string
      closeCommandCenter: string
      openCommandCenter: string
      showTerminal: string
      hideTerminal: string
      gateway: string
      gatewayReady: string
      gatewayNeedsSetup: string
      gatewayChecking: string
      gatewayConnecting: string
      gatewayOffline: string
      gatewayRestarting: string
      gatewayTitle: string
      agents: string
      closeAgents: string
      openAgents: string
      subagents: (count: number) => string
      failed: (count: number) => string
      running: (count: number) => string
      more: string
      cron: string
      openCron: string
      agenda: string
      openAgenda: string
      agendaPending: (count: number) => string
      starmap: string
      openStarmap: string
      turnRunning: string
      currentTurnElapsed: string
      contextUsage: string
      contextUsagePanel: {
        categories: {
          conversation: string
          mcp: string
          memory: string
          rules: string
          skills: string
          subagent_definitions: string
          system_prompt: string
          tool_definitions: string
        }
        empty: string
        loading: string
        percentFull: (percent: number) => string
        title: string
        tokenSummary: (used: string, max: string) => string
      }
      openContextUsage: string
      session: string
      runtimeSessionElapsed: string
      yoloOn: string
      yoloOff: string
      modelNone: string
      noModel: string
      switchModel: string
      openModelPicker: string
      modelTitle: (provider: string, model: string) => string
      providerModelTitle: (provider: string, model: string) => string
      /**
       * Sidecar-only update: the magpie adapter layer ships upstream far more
       * often than Plobi ships an installer, so this block (which sits under
       * the sidecar ledger in the gateway menu) says which build is running and
       * offers one explicit check / one explicit swap. Wording stays in product
       * terms — the reader asks "is what I'm running current", not "what does
       * the release pipeline do".
       */
      magpieUpdate: {
        title: string
        /** `running` is the build the sidecar is on now. */
        running: (version: string) => string
        unknown: string
        check: string
        checking: string
        available: (version: string) => string
        upToDate: string
        apply: string
        applying: string
        /** The download is measured from the `.part` file, so this is real. */
        downloading: (percent: number) => string
        verifying: string
        restarting: string
        probing: string
        applied: (version: string) => string
        failed: (reason: string) => string
      }
    }
  }

  rightSidebar: {
    aria: string
    panelsAria: string
    files: string
    terminal: string
    noFolderSelected: string
    changeCwdTitle: string
    remotePickerTitle: string
    remotePickerDescription: string
    remotePickerSelect: string
    folderTip: (cwd: string) => string
    openFolder: string
    refreshTree: string
    collapseAll: string
    filterFiles: string
    filterPlaceholder: string
    clearFilter: string
    searchEmpty: string
    searchEmptyBody: string
    searching: string
    searchLimited: (count: number) => string
    searchIndexLimited: (count: number) => string
    hideWorkspaceSidebar: string
    openWith: (name: string) => string
    chooseOpenWith: string
    openInFileManager: string
    openInTerminal: string
    workspaceAppsLoading: string
    openWorkspaceFailed: string
    previewUnavailable: string
    couldNotPreview: (path: string) => string
    noProjectTitle: string
    noProjectBody: string
    noProjectOpen: string
    noDiffs: string
    unreadableTitle: string
    unreadableBody: (error: string) => string
    emptyTitle: string
    emptyBody: string
    treeErrorTitle: string
    treeErrorBody: string
    tryAgain: string
    loadingTree: string
    loadingFiles: string
    terminalHide: string
    terminalsAria: string
    terminalNew: string
    terminalCloseOthers: string
    terminalCloseAll: string
    addToChat: string
    capabilitiesTitle: string
    capabilitiesAria: string
    capabilitiesSkills: string
    capabilitiesToolsets: string
    capabilitiesMcp: string
    capabilitiesHint: string
    capabilitiesGlobalOff: string
    capabilitiesEmpty: string
    capabilitiesLoadError: string
    capabilitiesToggleFailed: string
    /** WP-AGENT-MODEL-PICKER-MOUNT：这一个 Agent 的主模型（名册那一行的覆盖）。 */
    capabilitiesModel: string
    modelFollowDefault: string
    /** 跟随默认时补一句现在跟的是谁——「空」不等于「没读数」。 */
    modelFollowing: (model: string) => string
    modelExplicit: (model: string) => string
    /** 后端没回那颗标记（旧壳／装机副本就是这种）⇒ 界面不许断言"没覆盖"。 */
    modelStateUnknown: string
    modelSaved: string
    /** 撤回的口子还没开：这句是"不画假可点"的代价，必须让用户看得见原因。 */
  }

  preview: {
    emptyGuidanceTitle: string
    emptyGuidanceBody: string
    emptyGuidanceHint: string
    tab: string
    closeTab: (label: string) => string
    closeOthers: string
    closeToRight: string
    closeAll: string
    closePane: string
    loading: string
    unavailable: string
    opening: string
    hide: string
    openPreview: string
    openInBrowser: string
    linkHint: string
    sourceLineTitle: string
    source: string
    renderedPreview: string
    grid: string
    row: string
    column: string
    addRow: string
    addColumn: string
    diff: string
    unknownSize: string
    binaryTitle: string
    binaryBody: (label: string) => string
    largeTitle: string
    largeBody: (label: string, size: string) => string
    previewAnyway: string
    truncated: string
    noInlineTitle: string
    noInlineBody: (mimeType: string) => string
    edit: string
    editing: string
    unsavedChanges: string
    saveFailed: (message: string) => string
    diskChangedTitle: string
    diskChangedBody: string
    overwrite: string
    discardReload: string
    discardCloseBody: string
    discardCloseConfirm: string
    console: {
      deselect: string
      select: string
      copyFailed: string
      copyEntry: string
      sendEntry: string
      messages: (count: number) => string
      resize: string
      title: string
      selected: (count: number) => string
      sendToChat: string
      copySelected: string
      copyAll: string
      copy: string
      clear: string
      empty: string
      promptHeader: string
      sentTitle: string
      sentMessage: (count: number) => string
    }
    web: {
      appFailedToBoot: string
      serverNotFound: string
      failedToLoad: string
      tryAgain: string
      restarting: string
      askRestart: string
      lookingRestart: (taskId: string) => string
      restartingTitle: string
      restartingMessage: string
      startRestartFailed: (message: string) => string
      restartFailed: string
      hideConsole: string
      showConsole: string
      hideDevTools: string
      openDevTools: string
      finishedRestarting: (message?: string) => string
      failedRestarting: (message: string) => string
      unknownError: string
      restartedTitle: string
      reloadingNow: string
      restartFailedTitle: string
      restartFailedMessage: string
      stillWorking: string
      workspaceReloading: string
      fileChanged: (url: string) => string
      filesChanged: (count: number, url: string) => string
      watchFailed: (message: string) => string
      moduleMimeDescription: string
      loadFailedConsole: (code: number | undefined, message: string) => string
      unreachableDescription: string
      openTarget: (url: string) => string
      fallbackTitle: string
    }
  }

  selectionToolbar: {
    /** 复制选中的那一段（聊天与文件两处共用同一枚浮窗）。 */
    copy: string
    /** 引用选中的那一段——挂到输入框上方，发送时带上 `reply_to`。 */
    quote: string
    /** 下拉那一项：把这段话发给别的智能体。 */
    sendToAgent: string
    /** 文件侧：把选中的这一段加进本会话。 */
    addToChat: string
    /** 文件侧：让智能体只改选中的这一段。 */
    fixThisPart: string
    /** 文件侧：让智能体只改这一段的请求正文（`ref` 是那枚行段引用）。 */
    fixPrompt: (ref: string, snippet: string) => string
  },

  assistant: {
    thread: {
      /** 自己那条消息旁边的署名（用户 11-03：「用户的也要」）。与下面那三枚 `askedBy*`
       *  不是一回事：那三枚说"这条是谁发起的"，这一个说"这条是谁打的"。 */
      me: string
      /** 用户消息上的发起方徽标（`messages.asked_by`）。 */
      askedByMe: string
      askedBySecretary: string
      askedByUnrecorded: string
      loadingSession: string
      showEarlier: string
      loadingEarlier: string
      compactingContext: string
      contextCompacted: string
      loadingResponse: string
      resumeWhenBackgroundDone: (count: number) => string
      thinking: string
      today: (time: string) => string
      yesterday: (time: string) => string
      copy: string
      refresh: string
      moreActions: string
      branchNewChat: string
      dismissError: string
      readAloudFailed: string
      preparingAudio: string
      stopReading: string
      readAloud: string
      editMessage: string
      expandMessage: string
      scrollToBottom: string
      stop: string
      restorePrevious: string
      restoreCheckpoint: string
      restoreFromHere: string
      restoreTitle: string
      restoreBody: string
      restoreConfirm: string
      restoreNext: string
      goForward: string
      sendEdited: string
      attachingFile: string
    }
    approval: {
      gatewayDisconnected: string
      sendFailed: string
      run: string
      command: string
      moreOptions: string
      allowSession: string
      alwaysAllowMenu: string
      jumpToApproval: string
      reject: string
      alwaysTitle: string
      alwaysDescription: (pattern: string) => string
      alwaysAllow: string
    }
    clarify: {
      notReady: string
      gatewayDisconnected: string
      sendFailed: string
      expired: string
      loadingQuestion: string
      other: string
      placeholder: string
      skip: string
      continueLabel: string
    }
    tool: {
      code: string
      copyCode: string
      renderingImage: string
      copyOutput: string
      copyCommand: string
      copyContent: string
      copyUrl: string
      copyResults: string
      copyQuery: string
      copyFile: string
      copyPath: string
      outputAlt: string
      rawResponse: string
      copyActivity: string
      recoveredOne: string
      recoveredMany: (count: number) => string
      failedOne: string
      failedMany: (count: number) => string
      statusRunning: string
      statusError: string
      statusRecovered: string
      statusDone: string
      /** WP-UI-NO-INTERNALS: one-line label for a failed tool row. */
      failedShort: string
      /** 裁定 27: spoken add/update/cancel reads as done work, not a dispatch. */
      mutate: {
        cancelMatching: {
          empty: string
          fromDate: (date: string) => string
          more: (count: number) => string
          pending: string
          title: (count: number) => string
        }
        create: string
        delete: string
        pending: string
        update: string
      }
      /** 裁定 28.4: spoken read-back of the agenda (`query_agenda`). */
      query: {
        date: (date: string, count: number) => string
        empty: string
        more: (count: number) => string
        pending: (count: number) => string
        pendingTail: (count: number) => string
        today: (count: number) => string
        tomorrow: (count: number) => string
        viewing: string
        week: (count: number) => string
      }
      /** 裁定 28.4: spoken confirm/dismiss of a pending entry (`decide_pending`). */
      decide: {
        confirmed: string
        dismissed: string
        pending: string
        removed: string
      }
      /** 裁定 30.1: spoken read-back of project progress (`project_status`). */
      project: {
        empty: string
        hours: (hours: number) => string
        noRhythm: string
        title: (count: number) => string
        viewing: string
      }
      /** 裁定 32.5: spoken "plan my day" (`plan_day`) reads as a done work card. */
      planDay: {
        conflicts: (count: number) => string
        empty: string
        pending: string
        title: (date: string, count: number) => string
      }
      /** 裁定 36.3: spoken preference proposal (`plobi_checkin_respond`). */
      checkin: {
        empty: string
        pending: string
        title: (count: number) => string
      }
      actions: {
        read: string
        reading: string
        opened: string
        opening: string
        failedToOpen: string
        searched: string
        searching: string
        ran: string
        running: string
        ranCode: string
        runningCode: string
      }
      prefixes: {
        browser: string
        web: string
      }
      titleTemplates: {
        actionCommand: (action: string, command: string) => string
        actionQuoted: (action: string, value: string) => string
        actionTarget: (action: string, target: string) => string
        prefixedDone: (prefix: string, action: string) => string
        runningPrefixedTool: (prefix: string, action: string) => string
        runningTool: (action: string) => string
      }
      titles: Record<ToolTitleKey, ToolTitleCopy>
    }
  }

  prompts: {
    gatewayDisconnected: string
    sudoSendFailed: string
    secretSendFailed: string
    sudoTitle: string
    sudoDesc: string
    sudoPlaceholder: string
    secretTitle: string
    secretDesc: string
    secretPlaceholder: string
  }

  desktop: {
    audioReadFailed: string
    sessionUnavailable: string
    createSessionFailed: string
    promptFailed: string
    /** A conversation the backend closed (app restart / idle reap) rejected the
     *  send. Shown instead of the gateway's raw internal string, and paired with
     *  `conversationEndedAction` so the user has something to click. */
    conversationEnded: string
    conversationEndedAction: string
    providerCredentialRequired: string
    emptySlashCommand: string
    desktopCommands: string
    /**
     * One label per slash command, shown in the slash popover and in `/help`.
     * The English text lives here rather than in `lib/desktop-slash-commands.ts`
     * because that table is read outside React too — a literal there would put
     * English on a Japanese or Traditional-Chinese screen.
     */
    slashCommands: {
      new: string
      branch: string
      yolo: string
      handoff: string
      agent: string
      skin: string
      skinList: string
      skinNext: string
      currentTheme: string
      title: string
      help: string
      browser: string
      journey: string
      model: string
      resume: string
      agents: string
      background: string
      compress: string
      debug: string
      goal: string
      personality: string
      pet: string
      hatch: string
      queue: string
      retry: string
      rollback: string
      save: string
      status: string
      steer: string
      stop: string
      tools: string
      undo: string
      usage: string
      version: string
      /** "Browse all sessions…" — the entry that opens the full session picker. */
      browseAllSessions: string
    }
    skillCommandsAvailable: (count: number) => string
    warningLine: (message: string) => string
    yoloArmed: string
    yoloOff: string
    yoloSystem: (active: boolean) => string
    yoloTitle: string
    yoloToggleFailed: string
    profileStatus: (current: string) => string
    unknownProfile: string
    noProfileNamed: (target: string, available: string) => string
    newChatsProfile: (name: string) => string
    setProfileFailed: string
    sttDisabled: string
    stopFailed: string
    regenerateFailed: string
    sessionLeasedTitle: string
    /** `{device}` 会被替换成接管设备的显示名。 */
    sessionLeasedMessage: string
    sessionLeasedUnknownDevice: string
    editFailed: string
    resumeFailed: string
    resumeStrandedTitle: string
    resumeStrandedBody: string
    resumeRetry: string
    nothingToBranch: string
    branchNeedsChat: string
    sessionBusy: string
    branchStopCurrent: string
    promptQueueFullTitle: string
    promptQueueFullBody: (max: number) => string
    promptQueueFullDetail: string
    branchNoText: string
    branchTitle: (n: number) => string
    branchFailed: string
    deleteFailed: string
    archived: string
    archiveFailed: string
    cwdChangeFailed: string
    cwdStagedTitle: string
    cwdStagedMessage: string
    modelSwitchFailed: string
    /** The model in use stopped being servable by the local quota hub. */
    quotaFallbackTitle: string
    quotaFallbackMessage: (from: string, to: string, reason: string) => string
    quotaReason: {
      credential_expired: string
      quota_exhausted: string
      no_desktop_credential: string
      no_tools: string
      not_offered: string
      model_rejected: string
      no_subscription: string
      no_proxy: string
      proxy_unreachable: string
      disconnected: string
      unknown: (reason: string) => string
    }
    sessionExported: string
    sessionExportFailed: string
    imageSaved: string
    downloadStarted: string
    restartToUseSaveImage: string
    restartToSaveImages: string
    imageDownloadFailed: string
    openImage: string
    downloadImage: string
    savingImage: string
    imagePreviewFailed: string
    imageAttach: string
    imageWriteFailed: string
    imageAttachFailed: string
    attachImages: string
    clipboard: string
    noClipboardImage: string
    clipboardPasteFailed: string
    dropFiles: string
    handoff: {
      pickPlatform: string
      success: (platform: string) => string
      systemNote: (platform: string) => string
      failed: (error: string) => string
      timedOut: string
    }
  }

  errors: {
    genericFailure: string
    boundaryTitle: string
    boundaryDesc: string
    reloadWindow: string
    openLogs: string
  }

  ui: {
    search: {
      clear: string
    }
    pagination: {
      label: string
      previous: string
      previousAria: string
      next: string
      nextAria: string
    }
    sidebar: {
      title: string
      description: string
      toggle: string
    }
  }

  workbench: {
    aria: string
    tabs: {
      agenda: string
      diary: string
      files: string
      /** 右栏那个页签现在装的是**笔记**（档案改成了对话界面右上角的图标入口）。 */
      notes: string
      review: string
      browser: string
      terminal: string
    }
    actions: {
      agenda: string
      diary: string
      files: string
      notes: string
      review: string
      browser: string
      terminal: string
    }
    add: string
    close: (label: string) => string
    emptyTitle: string
    emptyBody: string
    noFolderTitle: string
    noFolderBody: string
    browser: {
      placeholder: string
      back: string
      forward: string
      reload: string
      go: string
      newTabTitle: string
      newTabBody: string
      loadFailed: string
      invalidUrl: string
    }
    /** 插件自带界面（`plugin:<目录>` 那个 iframe）的载入态与兜底提示。 */
    pluginFrame: {
      loading: string
      failedTitle: string
      failedBody: string
      retry: string
      /** 退避重试用尽后的那一句（替代 `failedBody`，说明试了几次）。 */
      retryExhaustedBody: string
      /** 被"常驻上限"卸载时的那一句（不是错误，点一下能重新载入）。 */
      suspendedBody: string
    }
    office: {
      loading: string
      unavailable: string
      readOnly: string
      findPlaceholder: string
      copyAll: string
      copied: string
      openExternal: string
      archiveEmpty: string
      highlight: string
      note: string
      saveMarks: string
      restoreOriginal: string
      marksSaved: string
      notePlaceholder: string
      truncated: (rows: number, cols: number) => string
      tooLarge: (mb: number) => string
      sheet: string
      legacyNote: string
      save: string
      saving: string
      saved: string
      cancel: string
      conflict: string
      saveFailed: string
      review: string
      reload: string
      hint: string
      diskChanged: string
      dismiss: string
      convertToXlsx: string
      converting: string
      convertFailed: string
      legacyTitle: string
      legacyBody: (sourceExt: string, targetExt: string) => string
      legacyConvertNote: string
      convertLegacy: (targetExt: string) => string
    }
  }
}
