---
title: "unshare로 user namespace와 UTS namespace 확인"
description: "Ubuntu 26.04.1에서 unshare -Ur과 -Uru로 hostname 변경을 시험한 기록"
cat: research
---

일반 사용자가 user namespace를 만들고 그 안에서 root가 됐을 때 hostname을 바꿀 수 있는지 확인했다. VMware에 설치한 Ubuntu 26.04.1에서 진행했다.

## AppArmor 제한

처음에는 hostname을 바꾸기도 전에 unshare가 실패했다.

```
boheme@ubuntu:~$ unshare -Ur hostname testns
unshare: write failed /proc/self/uid_map: Operation not permitted
boheme@ubuntu:~$ unshare -Uru hostname testns
unshare: write failed /proc/self/uid_map: Operation not permitted
```

원인은 Ubuntu의 AppArmor 설정이었다. Ubuntu는 일반 사용자가 만든 user namespace 안에서 권한을 쓰지 못하게 기본으로 막아 둔다. `-r` 옵션은 현재 사용자를 namespace 안의 root로 매핑하려고 `uid_map`에 값을 쓰는데, 이 단계에서 막힌 것이다.

실습용 VM이라 `kernel.apparmor_restrict_unprivileged_userns` 값을 0으로 바꾸고 진행했다. 커널 공격에 노출되는 범위를 줄이려고 넣은 제한이라 평소 쓰는 PC에서는 끄지 않는 게 좋다.

## hostname 변경

설정을 바꾼 뒤 같은 명령을 다시 실행했다.

```
boheme@ubuntu:~$ unshare -Ur hostname testns
hostname: you must be root to change the host name
boheme@ubuntu:~$ unshare -Uru hostname testns
boheme@ubuntu:~$
```

`-Ur`은 이번에는 namespace를 만드는 데까지는 됐지만 hostname 변경이 거부됐다. `-r`로 root가 된 상태인데도 root여야 한다는 메시지가 나온다. UTS namespace까지 새로 만드는 `-u`를 붙이면 에러 없이 끝난다.

프로세스가 어느 namespace에 속해 있는지는 `/proc/self/ns`에서 볼 수 있다. 세 경우의 번호를 비교했다.

```
boheme@ubuntu:~$ readlink /proc/self/ns/user /proc/self/ns/uts /proc/self/ns/net
user:[4026531837]
uts:[4026531838]
net:[4026531833]
boheme@ubuntu:~$ unshare -Ur readlink /proc/self/ns/user /proc/self/ns/uts /proc/self/ns/net
user:[4026532705]
uts:[4026531838]
net:[4026531833]
boheme@ubuntu:~$ unshare -Uru readlink /proc/self/ns/user /proc/self/ns/uts /proc/self/ns/net
user:[4026532705]
uts:[4026532706]
net:[4026531833]
```

`-Ur`에서는 user 번호만 바뀌고 uts는 원래 셸과 같은 4026531838이다. hostname은 UTS namespace에 들어 있으므로, 이 상태에서 hostname을 바꾸면 VM 전체의 hostname을 바꾸는 셈이 된다.

커널은 hostname을 바꿀 때 그 UTS namespace를 소유한 user namespace에서 `CAP_SYS_ADMIN`이 있는지 검사한다. 원래 UTS namespace는 초기 user namespace 소유라서, 새 user namespace 안에서만 root인 프로세스는 통과하지 못한다. `-Uru`로 만든 UTS namespace는 새 user namespace가 소유하므로 통과한다.

`-Ur`과 `-Uru`의 user 번호가 4026532705로 같은데, 두 명령은 따로 실행했으니 같은 namespace는 아니다. 앞 명령이 끝나면서 namespace가 없어지고 그 번호가 다시 쓰인 것으로 보인다.

net 번호는 세 번 모두 같다. 네트워크 namespace는 `-n`을 붙여야 새로 만들어지고, 이번에는 시험하지 않았다.

## 참고 자료

- [namespaces(7)](https://man7.org/linux/man-pages/man7/namespaces.7.html)
- [user_namespaces(7)](https://man7.org/linux/man-pages/man7/user_namespaces.7.html)
- [unshare(1)](https://man7.org/linux/man-pages/man1/unshare.1.html)
