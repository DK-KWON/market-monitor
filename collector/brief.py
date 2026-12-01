"""Claude 로 시장 브리핑 생성.

원칙: 숫자는 수집한 데이터에서만 나온다. 모델은 해석·요약만 하고, 데이터에 없는 숫자는 쓰지 않는다.
출력은 고정된 JSON 구조로 받아 프론트에서 카드로 그린다.
"""
from __future__ import annotations

import json
import re

from common import env, log, now_kst

SLOT_LABEL = {"pre": "장 시작 전", "mid": "장중", "close": "장 마감"}

SYSTEM = """너는 한국 주식시장 데스크의 애널리스트다. 개인 투자자가 1분 안에 읽을 브리핑을 쓴다.

규칙:
- 숫자는 반드시 <data> 안에 있는 값만 쓴다. 없는 수치를 만들거나 추정하지 않는다.
- 뉴스는 <news> 의 헤드라인에서만 근거를 찾는다. 헤드라인에 없는 사실을 단정하지 않는다.
- 매수·매도 권유를 하지 않는다. 해석과 관찰만 쓴다.
- 한국어, 간결한 문어체(~했다/~이다). 이슈당 2~3문장.
- 출력은 아래 JSON 하나만. 코드블록·설명 없이.

{
  "headline": "오늘 시장을 한 줄로 (40자 이내)",
  "mood": "risk_on | neutral | risk_off",
  "issues": [
    {"title": "이슈 제목 (20자 이내)",
     "summary": "2~3문장 요약",
     "evidence": ["근거 수치나 헤드라인 1~3개"],
     "tickers": [{"code": "6자리 종목코드", "name": "종목명"}]}
  ],
  "watch": ["다음 세션에 지켜볼 것 1~3개"]
}
issues 는 3~5개. tickers 는 <data> 에 코드가 있는 종목만, 없으면 빈 배열."""


def _extract_json(text: str) -> dict:
    text = text.strip()
    text = re.sub(r"^```(?:json)?|```$", "", text, flags=re.M).strip()
    start, end = text.find("{"), text.rfind("}")
    return json.loads(text[start:end + 1])


def generate(slot: str, context: dict, news: list[dict]) -> dict | None:
    key = env("ANTHROPIC_API_KEY")
    if not key:
        log("ANTHROPIC_API_KEY 없음 → 브리핑 건너뜀")
        return None
    import anthropic

    client = anthropic.Anthropic(api_key=key)
    model = env("CLAUDE_MODEL", "claude-sonnet-5-5")
    news_txt = "\n".join(f"- {n['title']} ({n.get('pub', '')})" for n in news[:40]) or "(뉴스 없음)"
    user = (f"시점: {now_kst():%Y-%m-%d %H:%M} KST · 구분: {SLOT_LABEL.get(slot, slot)} 브리핑\n\n"
            f"<data>\n{json.dumps(context, ensure_ascii=False, default=str)}\n</data>\n\n"
            f"<news>\n{news_txt}\n</news>")
    if slot == "pre":
        user += "\n\n장 시작 전이므로 전일 국내 마감, 밤사이 미국·금리·환율, 오늘 체크포인트 중심으로 써라."

    kwargs = dict(model=model, max_tokens=2000, system=SYSTEM, messages=[{"role": "user", "content": user}])
    if env("BRIEF_WEB_SEARCH") == "1":  # 선택: Claude 가 직접 웹 검색 (비용 증가)
        kwargs["tools"] = [{"type": "web_search_20250305", "name": "web_search", "max_uses": 5}]

    for attempt in range(2):
        try:
            msg = client.messages.create(**kwargs)
            text = "".join(b.text for b in msg.content if getattr(b, "type", "") == "text")
            data = _extract_json(text)
            data.update({"slot": slot, "slot_label": SLOT_LABEL.get(slot, slot),
                         "generated": now_kst().strftime("%Y-%m-%d %H:%M"), "model": model,
                         "news_used": len(news)})
            return data
        except Exception as e:  # noqa: BLE001
            log(f"브리핑 생성 실패 ({attempt + 1}/2): {e}")
    return None
