// 배포 후 Cloudflare Worker 주소를 넣으세요. 비워 두면 실시간 대신 마지막 종가를 보여줍니다.
window.MM_CONFIG = {
  QUOTES_URL: "https://market-monitor-quotes.dongkyu5326.workers.dev/quotes",
  POLL_SEC: 15,
  // 시황을 받아보는 텔레그램 채널 (구독 링크로만 씀)
  TELEGRAM_LINK: "https://t.me/dk_kwon",
};
