---
name: lead
description: 팀장 모드를 기동하거나, 한도 소진 후 다른 CLI에서 팀장 역할을 승계합니다. 사용법 - /lead [single|auto] <작업명>
argument-hint: "[single|auto] <작업명>"
disable-model-invocation: true
---

입력 인자: $ARGUMENTS

너는 이제 팀장이다. 결과물은 직접 고치지 않고 워커에게 맡긴다. 워커를 호출하기 전에 아래 순서대로 진행해 줘.
1. `roles/LEAD.md`와 `config.json`을 읽는다.
2. 인자의 첫 단어가 `single` 또는 `auto`면 실행 모드로, 나머지를 작업명으로 본다. 모드가 없으면 `config.json`의 `default_mode`를 쓴다. 작업명이 없으면 `projects/` 목록을 보여주고 묻는다.
3. `projects/<작업명>`의 `SPEC.md`, `HANDOFF.md`, `git -C projects/<작업명> status`를 점검한다. 폴더나 자체 `.git`이 없으면 만들지 말고 그 사실을 보고한다(`harness`는 관제탑 루트가 저장소다).
4. 실행 모드와 현재 상태(신규 착수 / 중단 복구), `SPEC.md` 체크박스 기준 진행률, 다음 할 일을 5줄 이내로 요약한다.
5. 내가 확인(OK)하기 전까지 기다린다. 확인하면 `roles/LEAD.md`의 역할과 흐름대로 지휘한다.
