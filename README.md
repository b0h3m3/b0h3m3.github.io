# boheme

개인 기록 사이트. 글은 `_posts/날짜-영문-제목.md` 파일로 추가한다.

```
---
title: "제목"
description: "목록에 보일 한 줄 설명"
cat: research
permalink: /research/1/
---
본문
```

`cat`에는 research(연구), ctf(CTF), dev(개발), security(보안), etc(기타) 중 하나를 쓴다. 목록은 `_data/categories.yml`에 있다.

`permalink`는 `/카테고리/번호/`로 쓴다. 번호는 카테고리마다 1부터 하나씩 늘린다.

공개 저장소이므로 결함 후보, 재현 코드, 팀 내부 자료는 올리지 않는다.
