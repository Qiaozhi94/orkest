// 只负责从设计链接进入示例任务。所有页面、样式与事件由发布包提供。
window.__ModuleLoader__.load({
  id: '@qiaozhi/orkest-room-design',
  factory: () => ({
    inject: ['orkestWorkbench'],
    apply(ctx) {
      const params = new URLSearchParams(location.hash.slice(1))
      const roomId = params.get('room')
      if (!roomId) return
      ctx.effect(() => {
        let stopped = false
        let timer
        let remaining = 60
        async function enter() {
          const result = await ctx.orkestWorkbench.open({ roomId, focusTaskAttention: true })
          if (stopped) return
          if (result !== 'not_found') {
            window.dispatchEvent(new CustomEvent('orkest-design-room-opened', { detail: roomId }))
            return
          }
          if (--remaining > 0) timer = setTimeout(enter, 250)
          else console.error('未能打开设计会话')
        }
        void enter()
        return () => { stopped = true; clearTimeout(timer) }
      }, 'orkest-room-design: open')
    },
  }),
})
