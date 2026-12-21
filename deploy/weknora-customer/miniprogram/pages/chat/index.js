const site = require('../../site');

Page({
  data: { src: site + '/?from=miniprogram', failed: false },

  onError() {
    this.setData({ failed: true });
  },

  retry() {
    this.setData({ failed: false });
  },

  copyLink() {
    wx.setClipboardData({ data: site + '/' });
  },

  onShareAppMessage() {
    // 固定分享图，避免微信默认截取当前客户的咨询内容。
    return {
      title: '蓝峰晟图智能客服 · 问小蓝，选电脑、比配置、查证书',
      path: '/pages/chat/index',
      imageUrl: '/share.png',
    };
  },
});
