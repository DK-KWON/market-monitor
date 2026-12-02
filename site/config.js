// 배포 후 Cloudflare Worker 주소를 넣으세요. 비워 두면 실시간 대신 마지막 종가를 보여줍니다.
window.MM_CONFIG = {
  QUOTES_URL: "https://market-monitor-quotes.dongkyu5326.workers.dev/quotes",
  POLL_SEC: 15,
  // 시황글을 보여줄 공개 텔레그램 채널 (워커의 /telegram 이 최근 글을 읽어 옴)
  TELEGRAM_URL: "https://market-monitor-quotes.dongkyu5326.workers.dev/telegram",
  TELEGRAM_CHANNEL: "dk_kwon",
};
