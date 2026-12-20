// 后台闹钟：每分钟唤醒一次，避免标签页在后台被节流导致 20 分钟计时失效
function ensureAlarm() {
  chrome.alarms.create('wl-tick', { periodInMinutes: 1 });
}

chrome.runtime.onInstalled.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureAlarm);

chrome.alarms.onAlarm.addListener(function (alarm) {
  if (!alarm || alarm.name !== 'wl-tick') return;
  chrome.tabs.query({ url: '*://*.sflep.com/*' }, function (tabs) {
    (tabs || []).forEach(function (tab) {
      if (tab && tab.id != null) {
        chrome.tabs.sendMessage(tab.id, { type: 'WL_TICK' }, function () {
          // 读取 lastError 以静默处理没有 content script 的页面
          void chrome.runtime.lastError;
        });
      }
    });
  });
});
