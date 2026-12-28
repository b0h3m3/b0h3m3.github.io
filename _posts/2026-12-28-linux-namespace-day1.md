---
title: "리눅스 namespace 1일차: 안에서 root인데 왜 호스트 이름을 못 바꿀까"
description: "unshare로 namespace를 만들고, 같은 hostname 명령의 결과가 왜 달라지는지 확인했다."
tags: [namespace, unshare, Ubuntu]
---

user namespace 안에서 root가 되어도 모든 것을 바꿀 수 있는 것은 아니다. **바꾸려는 자원을 어느 user namespace가 소유하는지**에 따라 결과가 달라진다.

## 실습 환경

- VMware 가상머신, Ubuntu 26.04.1
- 일반 사용자로 실행

## 처음 만난 오류

```
$ unshare -Ur hostname testns
unshare: write failed /proc/self/uid_map: Operation not permitted
```

Ubuntu는 AppArmor로 일반 사용자의 user namespace를 제한한다. 실습용 가상머신에서만 아래 설정으로 제한을 껐다. 이 제한은 커널 공격을 줄이는 보호 장치이므로 평소에 쓰는 컴퓨터에서는 켜 두는 편이 좋다.

```
kernel.apparmor_restrict_unprivileged_userns=0
```

## 같은 명령, 다른 결과

```
$ unshare -Ur hostname testns
hostname: you must be root to change the host name
$ unshare -Uru hostname testns
$
```

첫 번째는 실패하고 두 번째는 성공했다. 차이는 `-u` 하나다. `-U`는 user namespace, `-r`은 안에서 root로 연결, `-u`는 호스트 이름을 담는 UTS namespace를 새로 만드는 옵션이다.

## namespace 번호로 이유 확인하기

`readlink /proc/self/ns/user /proc/self/ns/uts /proc/self/ns/net`으로 번호를 비교했다.

| 실행 방법 | user | uts | net |
| --- | --- | --- | --- |
| 원래 셸 | 4026531837 | 4026531838 | 4026531833 |
| `unshare -Ur` | **4026532705** | 4026531838 | 4026531833 |
| `unshare -Uru` | **4026532705** | **4026532706** | 4026531833 |

- `-Ur`은 user만 새로 만든다. UTS namespace는 원래 것이므로, 안쪽 root에게는 호스트 이름을 바꿀 권한이 없다.
- `-Uru`는 UTS도 새로 만든다. 새 UTS namespace는 새 user namespace의 소유이므로 바꿀 수 있다.

두 실행의 user 번호가 같지만 같은 namespace는 아니다. 첫 번째 namespace는 명령이 끝나면서 사라졌고, 번호가 재사용된 것으로 보인다. 번호 비교는 두 namespace가 모두 살아 있을 때만 믿을 수 있다.

## 배운 것

1. 프로세스는 namespace를 종류마다 하나씩 가리킨다.
2. user를 제외한 namespace에는 그것을 소유하는 user namespace가 있다.
3. 커널은 "root인가"보다 "이 자원의 주인 쪽에서 권한이 있는가"를 본다.

## 참고

- `man 7 namespaces`, `man 7 user_namespaces`, `man 1 unshare`
