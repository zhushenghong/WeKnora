const site = require('../../site');
const home = site + '/?from=miniprogram';

Page({
  data: { src: home, failed: false, view: 'chat', pending: false, notice: '' },

  onLoad(options) {
    // 仅识别固定页面，不读取分享链接里的地址、身份或会话参数。
    if (options.view === 'login' || options.view === 'service') this.setData({ view: options.view });
  },

  login() {
    if (this.data.pending || this.data.view !== 'login') return;
    this.setData({ pending: true, notice: '' });
    const fail = () => {
      if (!this.closed) this.setData({ pending: false, notice: '暂时无法登录，请稍后重试或返回咨询。' });
    };
    wx.login({
      timeout: 6000,
      fail,
      success: ({ code }) => {
        if (this.closed || !code) return fail();
        this.task = wx.request({
          url: site + '/wx/login',
          method: 'POST',
          timeout: 9000,
          data: { code },
          fail,
          success: ({ statusCode, data }) => {
            if (this.closed) return;
            if (statusCode !== 200 || !data || !/^[a-f0-9]{64}$/.test(data.ticket)) return fail();
            // 片段不随 HTTP 请求发送。网页立即清除并一次性兑换，分享仍使用固定首页。
            this.setData({ src: home + '#ticket=' + data.ticket, view: 'chat', pending: false });
          },
        });
      },
    });
  },

  onUnload() {
    this.closed = true;
    if (this.task) this.task.abort();
  },

  back() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else this.setData({ view: 'chat', src: home });
  },

  onError() {
    this.setData({ failed: true });
  },

  retry() {
    const needsLogin = this.data.src !== home;
    this.setData({ failed: false, src: home, view: needsLogin ? 'login' : 'chat' });
  },

  copyLink() {
    wx.setClipboardData({ data: site + '/' });
  },

  onShareAppMessage() {
    return {
      title: '蓝峰晟图智能客服 · 问小蓝，选电脑、比配置、查证书',
      path: '/pages/chat/index',
      imageUrl: '/share.png',
    };
  },
});
