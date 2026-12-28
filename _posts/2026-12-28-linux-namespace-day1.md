---
title: "리눅스 namespace 정리와 unshare 실습"
description: "namespace 8종, user namespace와 capability 정리, Ubuntu 26.04.1에서 unshare로 확인한 기록"
cat: research
---

namespace와 capability를 공부하고, unshare로 user namespace와 UTS namespace를 만들어 hostname을 바꿀 수 있는지 확인했다. 실습은 VMware에 설치한 Ubuntu 26.04.1에서 했다.

## namespace

namespace는 같은 커널을 쓰는 프로세스들이 시스템 자원을 서로 다르게 보도록 나누는 기능이다. 컨테이너가 이 기능을 쓴다. 가상머신과 달리 커널은 하나를 같이 쓰기 때문에, 커널에 취약점이 있으면 namespace 안에서도 호스트까지 영향을 줄 수 있다.

종류는 8가지다.

| 종류 | 플래그 | 나누는 것 |
| --- | --- | --- |
| user | `CLONE_NEWUSER` | UID, GID, capability |
| network | `CLONE_NEWNET` | 네트워크 장치, IP 주소, 라우팅, 포트 |
| UTS | `CLONE_NEWUTS` | hostname, NIS 도메인 이름 |
| mount | `CLONE_NEWNS` | 마운트 목록 |
| PID | `CLONE_NEWPID` | 프로세스 번호 |
| IPC | `CLONE_NEWIPC` | System V IPC, POSIX 메시지 큐 |
| cgroup | `CLONE_NEWCGROUP` | cgroup 루트 디렉터리 |
| time | `CLONE_NEWTIME` | monotonic, boottime 시계 |

mount namespace는 가장 먼저 만들어져서 플래그 이름에 mount가 없고 그냥 `CLONE_NEWNS`다. time namespace를 나눠도 현재 날짜와 시각은 그대로 공유한다.

cgroup과 namespace는 하는 일이 다르다. cgroup은 프로세스 묶음이 쓰는 CPU나 메모리 양을 제한하고, namespace는 무엇이 보이는지를 나눈다. cgroup namespace는 자원을 제한하는 게 아니라 cgroup 경로가 보이는 기준만 바꾼다.

## 프로세스와 namespace의 관계

프로세스가 namespace라는 공간 안에 들어 있다기보다, 프로세스마다 종류별로 namespace를 하나씩 가리키는 구조다. 따로 만들지 않아도 부팅할 때 생긴 초기 namespace에 속한다. 자식 프로세스는 보통 부모와 같은 namespace를 가리킨다.

현재 셸에서 확인하면 이렇게 나온다.

```
boheme@ubuntu:~$ ls -l /proc/self/ns
total 0
lrwxrwxrwx 1 boheme boheme 0 Dec 28 14:36 cgroup -> 'cgroup:[4026531835]'
lrwxrwxrwx 1 boheme boheme 0 Dec 28 14:36 ipc -> 'ipc:[4026531839]'
lrwxrwxrwx 1 boheme boheme 0 Dec 28 14:36 mnt -> 'mnt:[4026531832]'
lrwxrwxrwx 1 boheme boheme 0 Dec 28 14:36 net -> 'net:[4026531833]'
lrwxrwxrwx 1 boheme boheme 0 Dec 28 14:36 pid -> 'pid:[4026531836]'
lrwxrwxrwx 1 boheme boheme 0 Dec 28 14:36 pid_for_children -> 'pid:[4026531836]'
lrwxrwxrwx 1 boheme boheme 0 Dec 28 14:36 time -> 'time:[4026531834]'
lrwxrwxrwx 1 boheme boheme 0 Dec 28 14:36 time_for_children -> 'time:[4026531834]'
lrwxrwxrwx 1 boheme boheme 0 Dec 28 14:36 user -> 'user:[4026531837]'
lrwxrwxrwx 1 boheme boheme 0 Dec 28 14:36 uts -> 'uts:[4026531838]'
```

대괄호 안의 번호가 같으면 같은 namespace다. 종류는 8개인데 10줄이 나오는 이유는 `pid_for_children`과 `time_for_children` 때문이다. PID와 time namespace는 unshare를 호출한 프로세스가 아니라 그 뒤에 만든 자식부터 적용돼서, 자식이 들어갈 namespace를 따로 보여 준다.

커널에서는 대부분의 namespace 포인터가 `struct nsproxy`에 모여 있다. user namespace만 권한 정보를 담는 `struct cred`에 있다.

## user namespace와 capability

capability는 root의 권한을 작업별로 나눈 것이다. 네트워크 설정을 바꾸려면 `CAP_NET_ADMIN`, hostname을 바꾸거나 마운트하려면 `CAP_SYS_ADMIN`이 필요하다. 프로세스의 capability는 `/proc/self/status`의 Cap 항목에 있고, 권한 검사에는 그중 effective(`CapEff`)를 쓴다.

user namespace를 새로 만들면 그 안에서는 모든 capability를 가진다. 대신 그 capability는 해당 user namespace와 그 아래에서만 통한다. 부모 쪽에서 권한이 있으면 자식 namespace에도 권한이 있지만, 자식에서 root라고 해서 부모 쪽 권한이 생기지는 않는다.

user를 뺀 나머지 namespace에는 각각 소유자인 user namespace가 있다. 만들 당시 프로세스가 속한 user namespace가 소유자가 된다. 그래서 커널이 자원을 바꿔도 되는지 검사할 때는 그 자원을 소유한 user namespace에서 capability가 있는지를 본다.

나눠지지 않는 것도 있다. 커널 모듈을 올리거나 시스템 시각을 바꾸는 작업은 초기 user namespace의 권한이 필요해서, 새 user namespace의 root로는 할 수 없다.

## unshare 옵션

실습에 쓴 옵션은 세 가지다.

- `-U`: 새 user namespace를 만든다.
- `-r`: 현재 사용자를 새 user namespace의 root(UID 0)로 매핑한다.
- `-u`: 새 UTS namespace를 만든다.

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

원래 셸, `-Ur`, `-Uru`의 namespace 번호를 비교했다.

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

커널의 `sethostname` 코드는 현재 UTS namespace를 소유한 user namespace에서 `CAP_SYS_ADMIN`이 있는지 검사한다.

```c
if (!ns_capable(current->nsproxy->uts_ns->user_ns, CAP_SYS_ADMIN))
	return -EPERM;
```

원래 UTS namespace는 초기 user namespace 소유라서, 새 user namespace 안에서만 root인 프로세스는 통과하지 못한다. `-Uru`로 만든 UTS namespace는 새 user namespace가 소유하므로 통과한다.

`-Ur`과 `-Uru`의 user 번호가 4026532705로 같은데, 두 명령은 따로 실행했으니 같은 namespace는 아니다. 앞 명령이 끝나면서 namespace가 없어지고 그 번호가 다시 쓰인 것으로 보인다.

net 번호는 세 번 모두 같다. 네트워크 namespace는 `-n`을 붙여야 새로 만들어지고, 이번에는 시험하지 않았다.

## 참고 자료

- [namespaces(7)](https://man7.org/linux/man-pages/man7/namespaces.7.html)
- [user_namespaces(7)](https://man7.org/linux/man-pages/man7/user_namespaces.7.html)
- [capabilities(7)](https://man7.org/linux/man-pages/man7/capabilities.7.html)
- [unshare(1)](https://man7.org/linux/man-pages/man1/unshare.1.html)
- [kernel/sys.c](https://github.com/torvalds/linux/blob/v6.18/kernel/sys.c)
