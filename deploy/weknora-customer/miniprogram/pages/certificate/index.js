const site = require('../../site');
const ticket = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

Page({
  data: { message: '正在下载证书…', retryable: false, opened: false, canCopy: false },

  onLoad({ id }) {
    // 只接收网关发放的临时编号。访问权限与有效期仍由网关核验。
    if (typeof id !== 'string' || !ticket.test(id)) {
      this.setData({ message: '证书链接无效，请返回小蓝重新查询。' });
      return;
    }
    this.url = site + '/certificates/' + id + '/download';
    this.download();
  },

  download() {
    if (!this.url || this.busy || this.closed) return;
    this.busy = true;
    this.setData({ message: '正在下载证书…', retryable: false, opened: false, canCopy: false });
    this.task = wx.downloadFile({
      url: this.url,
      timeout: 45000,
      success: ({ statusCode, tempFilePath, filePath }) => {
        if (this.closed) return;
        if (statusCode !== 200) return this.downloadFailed({ statusCode });
        const path = tempFilePath || filePath;
        if (!path) return this.finish('微信未能保存证书，请检查手机存储空间后重试。');
        this.setData({ message: '正在打开证书…' });
        wx.openDocument({
          filePath: path,
          fileType: 'pdf',
          showMenu: true,
          success: () => this.finish('证书已打开。可在阅读器右上角菜单中选择可用操作。', true, true),
          fail: () => this.finish('证书已下载，微信未能打开 PDF。可以复制链接到浏览器查看。'),
        });
      },
      fail: (error) => this.downloadFailed(error),
    });
  },

  downloadFailed(error = {}) {
    // 各端的 HTTP 错误可能在 success 或 fail 返回。错误原文可能含临时链接，只展示分类提示。
    const detail = String(error.errMsg || '');
    const match = detail.match(/(?:status(?:\s*code)?|http)\s*[:=]?\s*(\d{3})\b/i);
    const status = Number(error.statusCode || (match && match[1]));
    if (status === 404 || status === 410)
      return this.finish('链接已失效，请返回小蓝重新查询。', false);
    if (status === 429) return this.finish('下载较频繁，请稍后重试。', true, false, false);
    if (status >= 400 && status <= 599)
      return this.finish('证书下载失败（HTTP ' + status + '），请稍后重试。');
    if (/domain list|domain not|not in.*domain|合法域名/i.test(detail))
      return this.finish('微信未放行下载域名。请退出小程序后重新进入，或复制链接到浏览器查看。');
    if (/timeout|timed out|超时/i.test(detail)) return this.finish('下载超时，请切换网络后重试。');
    if (/ssl|tls|certificate error|证书校验/i.test(detail))
      return this.finish('微信未能建立安全连接，请检查网络后重试。', true, false, false);
    if (/no space|storage|quota|空间/i.test(detail))
      return this.finish('微信存储空间不足，请清理空间后重试。');
    this.finish('微信下载中断，请重试或复制链接到浏览器查看。');
  },

  copyLink() {
    if (!this.url || this.closed || !this.data.canCopy) return;
    wx.setClipboardData({
      data: this.url,
      fail: () => this.finish('未能复制链接，请返回小蓝，在证书卡片上选择「复制链接」。'),
    });
  },

  finish(message, retryable = true, opened = false, canCopy = retryable && !opened) {
    if (this.closed) return;
    this.busy = false;
    this.setData({ message, retryable, opened, canCopy });
  },

  back() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.reLaunch({ url: '/pages/chat/index' });
  },

  onUnload() {
    this.closed = true;
    if (this.task) this.task.abort();
  },
});
