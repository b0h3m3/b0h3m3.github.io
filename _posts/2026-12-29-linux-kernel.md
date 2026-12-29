---
title: "리눅스 커널 공부: 구조부터 메모리 할당까지"
description: "커널의 구조, 부팅, 시스템 콜, 프로세스, 스케줄러, 인터럽트, 동기화, 물리 메모리 할당을 공부한 기록"
date: 2026-12-29 09:00:00 +0900
cat: security
permalink: /security/1/
---

리눅스 커널을 공부하고 있다. 지금까지 커널의 구조와 부팅, 시스템 콜, 프로세스, 스케줄러, 인터럽트, 동기화, 물리 메모리 할당까지 9개 장을 공부했고, 그 내용을 한 페이지에 모았다.

소스는 리눅스 6.18.23 기준이다. 긴 함수는 핵심만 남겼고, 주석 일부는 한국어로 바꿨다. 각 장 끝에 확인 문제와 풀이가 있다.

1. [커널이란 무엇인가](#ch1)
2. [소스 트리와 빌드](#ch2)
3. [부팅](#ch3)
4. [시스템 콜](#ch4)
5. [프로세스와 스레드](#ch5)
6. [스케줄러](#ch6)
7. [인터럽트와 지연 처리](#ch7)
8. [동기화](#ch8)
9. [물리 메모리 할당](#ch9)

## 1장 커널이란 무엇인가 {#ch1}

커널은 하드웨어를 직접 다루면서 여러 프로그램이 그 하드웨어를 안전하게 나눠 쓰도록 중재하는 프로그램이다. 브라우저, 셸, 데이터베이스는 모두 커널에 부탁해서 파일을 읽고 네트워크로 데이터를 보낸다.

### 커널이 없다면

커널 없이 프로그램 하나만 도는 컴퓨터를 생각해 보자. 프로그램은 디스크 컨트롤러의 레지스터에 직접 값을 써서 파일을 읽어야 한다. 디스크 모델이 바뀌면 프로그램도 고쳐야 한다. 프로그램을 두 개 돌리려면 둘이 메모리를 어떻게 나눌지, CPU를 언제 양보할지 서로 약속해야 한다. 한쪽이 약속을 어기거나 버그로 엉뚱한 주소에 쓰면 다른 쪽도 망가진다.

커널은 이 문제를 세 가지로 나눠서 푼다.

**추상화**는 서로 다른 하드웨어를 같은 모양으로 보이게 하는 일이다. 프로그램은 `open()`과 `read()`만 알면 된다. 그 아래가 NVMe SSD인지, USB 메모리인지, 네트워크 너머의 서버인지는 커널이 처리한다.

**자원 관리**는 한정된 CPU 시간, 메모리, 디스크 대역폭을 누구에게 얼마나 줄지 정하는 일이다. CPU가 4개인데 실행할 스레드가 200개라면, 커널의 스케줄러가 짧은 시간씩 번갈아 실행한다.

**보호**는 한 프로그램의 실수나 악의가 다른 프로그램과 시스템 전체로 번지지 않게 막는 일이다. 프로세스 A는 프로세스 B의 메모리를 볼 수 없고, 일반 사용자는 다른 사용자의 파일을 마음대로 읽을 수 없다.

보안을 공부하는 사람에게는 세 번째가 가장 중요하다. 커널은 보호 규칙을 강제하는 주체이므로, 커널에 결함이 있으면 그 위에 쌓은 규칙이 전부 의미를 잃는다.

### 운영체제와 커널은 같은 말이 아니다

Ubuntu는 운영체제 배포판이고, 리눅스는 그 안의 커널이다. 셸(`bash`), 기본 명령(`ls`, `cp`), C 라이브러리(glibc), 서비스 관리자(systemd), 데스크톱 화면은 모두 커널 밖에서 도는 일반 프로그램이다. 같은 리눅스 커널 위에 Ubuntu, Fedora, Alpine, Android처럼 전혀 다른 시스템을 만들 수 있는 이유가 여기에 있다.

`uname -r`은 커널 버전을, `/etc/os-release`는 배포판 버전을 알려 준다. 둘은 따로 바뀐다. 취약점 공지를 볼 때도 어느 쪽 버전을 말하는지 구분해야 한다.

### 두 개의 세계: 사용자 공간과 커널 공간

CPU에는 권한 수준이 있다. x86은 링(ring) 0부터 3까지 네 단계를 제공하는데, 리눅스는 그중 둘만 쓴다.

| 구분 | 사용자 공간 | 커널 공간 |
| --- | --- | --- |
| CPU 권한 | 링 3 | 링 0 |
| 도는 코드 | 응용 프로그램, 라이브러리 | 커널, 모듈, 드라이버 |
| 메모리 | 자기 프로세스의 메모리만 | 모든 메모리 |
| 하드웨어 접근 | 불가, 커널에 요청 | 가능 |
| 잘못된 메모리 접근 | 해당 프로세스만 종료 | 시스템 전체가 멈추거나 오염될 수 있음 |

링 3에서 하드웨어를 직접 건드리는 명령(예: 인터럽트를 끄는 `cli`)을 실행하면 CPU가 예외를 일으키고, 커널은 그 프로세스에 시그널을 보내 종료시킨다. 이 제한은 커널의 부탁이 아니라 CPU가 강제하는 것이다.

사용자 프로그램이 커널의 기능을 쓰려면 정해진 입구로 들어가야 한다. 그 입구가 **시스템 콜**(system call)이며 [4장](#ch4)에서 자세히 본다.

### 커널은 언제 실행되는가

커널은 뒤에서 계속 도는 감시 프로그램이 아니다. 대부분의 시간에 CPU는 사용자 프로그램을 실행하고, 커널 코드는 다음 일이 생겼을 때 실행된다.

1. **시스템 콜**: 프로그램이 커널에 일을 부탁했다.
2. **예외**(exception): 프로그램이 실행한 명령 때문에 CPU가 처리할 일이 생겼다. 아직 물리 메모리가 연결되지 않은 주소를 건드렸을 때 나는 페이지 폴트가 대표적이다.
3. **인터럽트**(interrupt): 장치가 신호를 보냈다. 네트워크 카드에 패킷이 도착했거나, 타이머가 울렸다.
4. **커널 스레드**: 커널이 스스로 만든 작업이 스케줄링됐다. `ps`에서 `[kworker/0:1]`처럼 대괄호로 보이는 것들이다.

1번과 2번은 현재 실행 중인 프로세스와 관련된 일이다. 이때 커널은 **프로세스 문맥**에서 돈다고 말한다. 권한 검사에서 "현재 프로세스"를 볼 수 있는 이유는 시스템 콜이 그 프로세스를 대신해 실행되기 때문이다. 3번은 현재 프로세스와 아무 관계가 없을 수 있다. 우연히 그 순간 CPU를 쓰던 프로세스가 중단됐을 뿐이다. 이 차이는 [7장](#ch7)에서 다시 중요해진다.

### 모놀리식 커널과 마이크로커널

리눅스는 **모놀리식**(monolithic) 커널이다. 파일 시스템, 네트워크, 장치 드라이버가 모두 하나의 주소 공간에서 링 0 권한으로 돈다. 함수 호출만으로 서로를 부를 수 있어 빠르지만, 드라이버 하나의 메모리 오류가 커널 전체를 망가뜨릴 수 있다.

**마이크로커널**(microkernel)은 스케줄링, 메모리, 프로세스 간 통신처럼 꼭 필요한 기능만 커널에 두고 나머지를 사용자 공간의 서버로 뺀다. 드라이버가 죽어도 그 서버만 다시 띄우면 되지만, 기능 하나를 쓰는 데 프로세스 사이의 메시지가 여러 번 오간다. seL4와 QNX가 이 계열이다.

리눅스는 모놀리식이면서 **모듈**을 지원한다. 실행 중에 코드를 커널에 넣고 뺄 수 있다. 다만 모듈도 링 0에서 돌기 때문에 격리되는 것은 아니다. 모듈은 구성을 유연하게 할 뿐 보안 경계를 만들지 않는다.

### 커널의 큰 구성

커널을 이루는 구성 요소는 다음과 같다.

| 구성 요소 | 하는 일 |
| --- | --- |
| 시스템 콜 계층 | 사용자 공간의 요청을 받는다 |
| 프로세스 관리, 스케줄러 | 실행 단위를 만들고 CPU를 나눠 준다 |
| 인터럽트, 동기화 | 장치 신호를 처리하고 동시 접근을 조율한다 |
| 메모리 관리 | 물리 메모리와 주소 공간을 관리한다 |
| VFS, 블록 계층 | 파일과 저장 장치를 다룬다 |
| 드라이버와 모듈 | 하드웨어를 붙인다 |
| 통신 | 시그널, 파이프, 소켓, 네트워크 |
| 권한과 격리 | 자격 증명, namespace, cgroup, LSM |

### 직접 해 보기

커널과 사용자 공간에서 각각 시간을 얼마나 쓰는지 본다.

```bash
time ls -lR /usr > /dev/null
```

`user`는 `ls` 자신의 코드가 쓴 CPU 시간이고, `sys`는 `ls`를 위해 커널이 쓴 CPU 시간이다. `real`이 둘의 합보다 크면 나머지는 디스크 등을 기다린 시간이다.

커널 스레드를 찾아본다. 2번 프로세스인 `kthreadd`의 자식이 커널 스레드다.

```bash
ps --ppid 2 -o pid,comm | head
```

### 확인 문제

1. 사용자 프로그램이 링 0 명령을 실행하지 못하게 막는 것은 커널인가 CPU인가?
2. 드라이버를 모듈로 분리하면 그 드라이버의 메모리 오류로부터 커널이 보호되는가?
3. 인터럽트 처리 코드에서 "현재 프로세스의 권한"을 검사하면 왜 문제가 되는가?

### 풀이

1. 직접 막는 것은 CPU다. 현재 특권 단계를 보고 예외를 일으킨다. 커널은 그 예외를 받아 프로세스에 시그널을 보낸다.
2. 보호되지 않는다. 모듈도 적재되면 커널과 같은 주소 공간과 특권에서 실행된다.
3. 인터럽트는 임의의 프로세스가 실행되던 중에 들어온다. 그때의 현재 프로세스는 요청한 사람과 관계가 없으므로 엉뚱한 사람의 권한을 검사하게 된다.

## 2장 소스 트리와 빌드 {#ch2}

리눅스 6.18.23의 소스는 C, 헤더, 어셈블리 파일만 합쳐 약 3,630만 줄이다. 그중 약 2,510만 줄, 즉 70% 가까이가 `drivers/`다. 핵심 기능이 모인 `kernel/`은 약 52만 줄, `mm/`은 약 21만 줄이다. 전부 읽을 수는 없고 그럴 필요도 없다. 필요한 곳을 찾아가는 방법을 아는 것이 먼저다.

(줄 수는 주석과 빈 줄을 포함해 센 값이다.)

### 디렉터리 지도

| 디렉터리 | 내용 |
| --- | --- |
| `arch/` | CPU 구조별 코드. x86은 `arch/x86/` |
| `kernel/` | 프로세스, 스케줄러, 시그널, 자격 증명, namespace 등 핵심 |
| `mm/` | 메모리 관리 |
| `fs/` | VFS와 개별 파일 시스템(`fs/ext4/`, `fs/proc/` 등) |
| `net/` | 네트워크 스택. 공통 코드는 `net/core/`, IPv4는 `net/ipv4/` |
| `security/` | LSM 뼈대와 AppArmor, SELinux, capability |
| `block/` | 블록 I/O 계층 |
| `io_uring/` | 비동기 I/O 인터페이스 |
| `ipc/` | System V IPC와 POSIX 메시지 큐 |
| `drivers/` | 장치 드라이버 |
| `init/` | 부팅 후반의 초기화 |
| `include/` | 공용 헤더. `include/uapi/`는 사용자 공간에 공개되는 부분 |
| `lib/` | 커널용 공용 라이브러리 |
| `rust/` | Rust로 드라이버를 쓰기 위한 바탕 |
| `tools/` | perf, 자체 시험(`tools/testing/selftests/`) 등 사용자 공간 도구 |
| `Documentation/` | 공식 문서 |

`include/uapi/`의 uapi는 userspace API의 줄임말이다. 여기 있는 구조체와 상수는 사용자 프로그램과의 약속이라 함부로 바꾸지 않는다. 반대로 커널 내부 함수는 버전마다 자유롭게 바뀐다. 커널 개발자들은 "사용자 공간을 깨뜨리지 않는다"는 원칙을 강하게 지키지만, 내부 API의 안정성은 약속하지 않는다.

### 버전 읽기

`6.18.23`에서 `6.18`은 새 기능이 들어간 기준 버전이고, `23`은 그 뒤에 나온 수정판의 번호다. 새 기준 버전은 대략 9\~10주마다 나온다. 일부 버전은 **장기 지원**(LTS, long-term support)으로 지정돼 몇 년간 수정이 이어진다.

코드가 흘러가는 길은 다음과 같다.

1. 개발자가 메일링 리스트에 패치를 보낸다.
2. 서브시스템 관리자가 검토해 자기 트리에 넣는다.
3. 리누스 토르발스의 메인라인(mainline) 트리에 합쳐진다.
4. 버그 수정은 안정(stable) 트리로 옮겨진다. 이를 백포트(backport)라 한다.
5. 배포판이 안정 트리를 가져와 자체 패치를 더한다.

이 흐름 때문에 Ubuntu 커널의 버전 숫자만 보고 특정 취약점이 있는지 판단하면 틀릴 수 있다. 배포판은 버전 숫자를 올리지 않고도 수정만 가져온다. 배포판의 보안 공지나 패키지 변경 기록을 확인해야 한다.

### 커널 코드의 문법적 특징

커널은 C로 쓰지만 표준 라이브러리를 쓰지 않는다. `printf` 대신 `printk` 계열을, `malloc` 대신 `kmalloc`을 쓴다. 처음 볼 때 막히는 표현 몇 가지를 먼저 익히면 읽기가 훨씬 쉬워진다.

**오류는 음수로 돌려준다.** 성공은 0이나 양수이고 실패는 `-EPERM`(권한 없음), `-ENOMEM`(메모리 부족) 같은 음수다. 사용자 공간의 C 라이브러리가 이 값을 `-1`과 `errno`로 바꿔 준다.

**포인터에 오류를 담는다.** 포인터를 돌려주는 함수는 실패했을 때 `ERR_PTR(-ENOMEM)`처럼 오류 번호를 주소 모양으로 바꿔 돌려준다. 받는 쪽은 `IS_ERR(p)`로 확인하고 `PTR_ERR(p)`로 번호를 꺼낸다. 이 확인을 빠뜨리면 오류 번호를 주소로 알고 접근하는 버그가 된다.

**정리는 goto로 한다.** 자원을 여러 개 얻는 함수는 실패한 지점에 따라 되돌릴 일이 다르다.

```c
ret = step_a();
if (ret)
        return ret;
ret = step_b();
if (ret)
        goto undo_a;
return 0;

undo_a:
        cleanup_a();
        return ret;
```

**likely와 unlikely**는 조건이 대체로 참인지 거짓인지를 컴파일러에 알려 주는 성능 힌트다. 의미는 바뀌지 않으므로 읽을 때는 무시해도 된다.

**`__user`**는 이 포인터가 사용자 공간의 주소라는 표시다. 커널이 직접 역참조하면 안 되고 `copy_from_user()` 같은 함수로만 접근해야 한다. sparse라는 검사 도구가 이 표시를 보고 잘못된 사용을 찾는다.

**container\_of**는 구조체 안에 박힌 멤버의 주소에서 바깥 구조체의 주소를 거꾸로 구하는 매크로다. 커널은 연결 리스트의 노드를 자료 안에 직접 넣어 두기 때문에 이 계산이 계속 나온다.

**함수 포인터 구조체**는 객체 지향의 인터페이스 역할을 한다. `struct file_operations`에는 `read`, `write`, `mmap` 같은 함수 포인터가 들어 있고, 파일 종류마다 다른 함수를 채운다. `file->f_op->read_iter(...)`라는 호출을 만나면 "이 파일 종류의 read\_iter는 무엇인가"를 따로 찾아야 한다.

### 원하는 코드 찾기

시스템 콜의 본체를 찾을 때는 함수 이름으로 검색하면 나오지 않는다. 커널은 매크로로 시스템 콜을 정의한다. `sethostname`은 인자가 두 개이므로 다음과 같이 찾는다.

```bash
grep -rn 'SYSCALL_DEFINE2(sethostname' kernel/
```

이름을 모를 때는 `grep -rn 'SYSCALL_DEFINE.(이름'`으로 숫자 자리를 비워 둔다.

소스를 내려받지 않고 웹에서 읽으려면 [Bootlin Elixir](https://elixir.bootlin.com/linux/latest/source)가 편하다. 식별자를 누르면 정의된 곳과 쓰인 곳을 모두 보여 준다. 화면 왼쪽에서 버전을 자기 커널에 맞추고 읽어야 한다.

어떤 줄이 왜 생겼는지는 git 기록이 가장 잘 설명한다. `git blame 파일`로 그 줄을 마지막으로 바꾼 커밋을 찾고 `git show 커밋`으로 설명을 읽는다. 커널 커밋 메시지는 이유를 자세히 적는 관례가 있어 문서보다 나을 때가 많다. `Fixes:`로 시작하는 줄은 그 버그가 처음 들어온 커밋을 가리킨다.

### 설정과 빌드

커널에는 수천 개의 설정 항목이 있고 결과는 `.config` 파일에 저장된다. 항목의 값은 보통 셋 중 하나다.

| 값 | 뜻 |
| --- | --- |
| `y` | 커널 이미지에 포함 |
| `m` | 모듈로 빌드 |
| 설정 없음 | 빌드하지 않음 |

각 항목의 정의는 `Kconfig` 파일에 있다. 예를 들어 `CONFIG_USER_NS`는 `init/Kconfig`에 있다. 소스에서 `#ifdef CONFIG_KEYS`를 만나면 그 설정이 켜진 커널에만 있는 코드라는 뜻이다. 같은 버전이라도 설정이 다르면 다른 커널이다.

현재 실행 중인 커널의 설정은 Ubuntu에서 `/boot/config-$(uname -r)`에 있다.

```bash
grep -E 'CONFIG_(USER_NS|NET_NS|KASAN|RANDOMIZE_BASE)[= ]' /boot/config-$(uname -r)
```

빌드의 큰 흐름은 설정 만들기, 컴파일, 설치 세 단계다. 시험용 커널이라면 설치하지 않고 QEMU로 띄우는 편이 안전하다. 부팅이 안 되는 커널을 만들어도 원래 시스템은 그대로다.

```bash
make defconfig
```

```bash
make -j$(nproc)
```

x86에서 결과물은 두 가지가 중요하다. `vmlinux`는 디버그 정보를 담을 수 있는 원본 ELF 파일로 분석과 디버깅에 쓴다. `arch/x86/boot/bzImage`는 압축된 부팅용 이미지다.

### 확인 문제

1. `include/uapi/`의 구조체를 바꾸는 일이 `kernel/`의 내부 구조체를 바꾸는 일보다 조심스러운 이유는?
2. 함수가 돌려준 포인터를 `NULL`과만 비교했는데 커널이 죽었다. 어떤 확인이 빠졌을 가능성이 큰가?
3. 배포판 커널의 버전이 취약한 버전 범위 안에 있다. 이것만으로 취약하다고 말할 수 있는가?

### 풀이

1. uapi의 구조체는 이미 컴파일된 사용자 프로그램과 약속한 모양이다. 바꾸면 그 프로그램들이 동작하지 않는다. 내부 구조체는 쓰는 곳을 함께 고치면 된다.
2. 오류를 `NULL`이 아니라 오류 번호를 담은 포인터로 돌려주는 함수였기 때문이다. `IS_ERR()`로 확인해야 한다.
3. 단정할 수 없다. 배포판은 버전 번호를 유지한 채 수정만 백포트한다. 배포판의 보안 공지나 변경 기록을 확인한다.

## 3장 부팅 {#ch3}

전원을 켠 뒤 로그인 화면이 나올 때까지 제어권은 펌웨어, 부트로더, 커널, 첫 번째 사용자 프로세스 순서로 넘어간다. 커널은 이 과정에서 메모리와 스케줄러를 준비하고, PID 1을 실행한 뒤로는 요청을 기다리는 쪽이 된다.

### 펌웨어와 부트로더

CPU는 전원이 들어오면 정해진 주소의 펌웨어를 실행한다. 요즘 PC는 UEFI, 오래된 PC는 BIOS다. 펌웨어는 메모리와 기본 장치를 초기화하고 디스크에서 부트로더를 찾아 실행한다. Ubuntu에서는 보통 GRUB이 그 역할을 한다.

GRUB은 디스크에서 두 파일을 메모리에 올린다.

- **커널 이미지**: `/boot/vmlinuz-버전`. 압축된 커널이다.
- **initramfs**: `/boot/initrd.img-버전`. 초기에 쓸 작은 루트 파일 시스템이다.

그리고 **커널 명령줄**을 넘겨준다. 명령줄은 부팅할 때 커널에 주는 설정으로, 실행 중인 시스템에서는 `/proc/cmdline`에서 볼 수 있다. `root=UUID=...`는 진짜 루트 파일 시스템의 위치이고, `quiet`은 메시지를 줄이라는 뜻이다.

**보안 부팅**(Secure Boot)을 켜면 이 단계마다 다음 단계의 서명을 확인한다. 펌웨어가 부트로더를, 부트로더가 커널을, 커널이 모듈을 확인하는 식으로 이어진다. 중간에 확인하지 않는 고리가 하나라도 있으면 그 뒤의 신뢰가 무너진다.

### 압축 해제와 KASLR

커널 이미지의 앞부분에는 자기 자신의 압축을 푸는 작은 코드가 있다. 이 코드는 커널을 풀어놓을 위치를 무작위로 고른다. 이것이 **KASLR**(kernel address space layout randomization)이다. 커널 함수의 주소가 부팅할 때마다 바뀌므로, 공격자가 주소를 미리 알고 코드를 짜기 어려워진다.

### start\_kernel

CPU 구조별 초기화가 끝나면 `init/main.c`의 `start_kernel()`로 들어온다. 커널에서 CPU 종류와 상관없는 C 코드가 본격적으로 시작되는 곳이다. 이 함수는 초기화 함수 약 100개를 차례로 부른다. 순서에는 이유가 있다. 앞의 것이 준비돼야 뒤의 것이 돌 수 있다.

```c
void start_kernel(void)
{
        ...
        local_irq_disable();        /* 아직 인터럽트를 처리할 수 없다 */
        ...
        setup_arch(&command_line);  /* CPU 구조별 설정, 메모리 지도 파악 */
        early_security_init();
        ...
        trap_init();                /* 예외 처리기 등록 */
        mm_core_init();             /* 메모리 할당기 */
        ...
        sched_init();               /* 스케줄러 */
        ...
        rcu_init();
        early_irq_init();
        timers_init();
        softirq_init();
        timekeeping_init();
        ...
        local_irq_enable();         /* 이제 인터럽트를 받는다 */
        ...
        console_init();
        ...
        cred_init();                /* 자격 증명 */
        fork_init();                /* 프로세스 생성 */
        uts_ns_init();
        security_init();            /* LSM */
        net_ns_init();              /* 최초의 network namespace */
        vfs_caches_init();          /* 파일 시스템 공통 계층 */
        signals_init();
        proc_root_init();           /* /proc */
        cgroup_init();
        ...
        rest_init();
}
```

메모리 할당기가 있어야 스케줄러가 자료구조를 만들 수 있고, 예외 처리기가 있어야 그 뒤의 오류를 잡을 수 있다. 인터럽트는 받아서 처리할 준비가 끝난 뒤에야 켠다. `cred_init()`과 `security_init()`이 첫 사용자 프로세스보다 훨씬 앞에 있다는 점도 눈여겨볼 만하다. 권한 체계는 사용자 코드가 돌기 전에 갖춰져야 한다.

호스트가 쓰는 최초의 namespace들은 이 과정에서 준비된다. 최초의 user namespace는 `init_user_ns`, 최초의 network namespace는 `init_net`이라는 전역 변수로 커널에 들어 있다. 권한 검사 함수 `capable()`이 "최초의 user namespace"를 기준으로 검사할 수 있는 이유다.

### 0번, 1번, 2번 프로세스

`start_kernel()`을 실행하던 흐름 자체가 PID 0인 **idle 태스크**가 된다. 마지막에 부르는 `rest_init()`이 나머지 둘을 만든다.

```c
static noinline void __ref __noreturn rest_init(void)
{
        ...
        /* init이 1번을 받도록 먼저 만든다 */
        pid = user_mode_thread(kernel_init, NULL, CLONE_FS);
        ...
        pid = kernel_thread(kthreadd, NULL, NULL, CLONE_FS | CLONE_FILES);
        ...
        cpu_startup_entry(CPUHP_ONLINE);   /* 0번은 idle 루프로 */
}
```

| PID | 이름 | 역할 |
| --- | --- | --- |
| 0 | swapper(idle) | 실행할 것이 없을 때 CPU를 쉬게 한다. `ps`에는 안 보인다 |
| 1 | init | 첫 번째 사용자 프로세스. Ubuntu에서는 systemd |
| 2 | kthreadd | 모든 커널 스레드의 부모 |

### 드라이버 초기화: initcall

PID 1이 될 `kernel_init`은 처음에는 커널 스레드로 돈다. 사용자 프로그램으로 넘어가기 전에 드라이버와 서브시스템의 초기화 함수를 부른다. 이 함수들은 각 소스 파일에서 `module_init()`이나 `subsys_initcall()` 같은 매크로로 등록해 둔 것이다. 순서는 등급으로 정한다.

```c
static const char *initcall_level_names[] __initdata = {
        "pure", "core", "postcore", "arch",
        "subsys", "fs", "device", "late",
};
```

버스를 관리하는 코드가 `subsys`에서 먼저 초기화되고, 그 버스에 꽂힌 장치의 드라이버가 `device`에서 초기화되는 식이다.

### 첫 사용자 프로세스

초기화가 끝나면 `kernel_init`은 부팅 때만 쓰는 메모리를 돌려주고, 코드 영역을 읽기 전용으로 바꾼 다음, 사용자 프로그램을 실행한다.

```c
free_initmem();          /* __init 표시가 붙은 코드와 데이터를 버린다 */
mark_readonly();         /* 커널 코드와 상수를 읽기 전용으로 */
...
if (!try_to_run_init_process("/sbin/init") ||
    !try_to_run_init_process("/etc/init") ||
    !try_to_run_init_process("/bin/init") ||
    !try_to_run_init_process("/bin/sh"))
        return 0;

panic("No working init found.  Try passing init= option to kernel. ...");
```

이보다 앞서 initramfs의 `/init`이나 명령줄의 `init=`으로 지정한 프로그램이 있으면 그것을 먼저 시도한다. `init=/bin/sh`를 주면 셸이 PID 1로 뜬다. 부트로더 화면에 접근할 수 있는 사람이 비밀번호 없이 관리자 셸을 얻는 고전적인 방법이기도 하다. 그래서 물리적으로 접근 가능한 컴퓨터는 디스크 암호화와 부트로더 보호가 필요하다.

### initramfs가 필요한 이유

루트 파일 시스템이 암호화된 디스크나 RAID 위에 있으면, 그것을 여는 데 필요한 드라이버와 프로그램도 어딘가에 있어야 한다. 그런데 그 어딘가가 바로 아직 열지 못한 루트 파일 시스템이다. initramfs는 이 순환을 끊기 위해 메모리에 먼저 올리는 작은 파일 시스템이다. 필요한 모듈을 넣고 진짜 루트를 마운트한 다음 그쪽의 init으로 넘긴다.

시험용 커널을 QEMU로 띄울 때는 거꾸로 이 성질을 이용한다. 시험 프로그램 하나만 넣은 initramfs를 만들면 디스크 이미지 없이도 부팅해서 실험할 수 있다.

### 직접 해 보기

부팅 메시지에서 이 장의 단계를 찾아본다.

```bash
sudo dmesg | head -40
```

```bash
cat /proc/cmdline
```

PID 1과 2를 확인한다.

```bash
ps -p 1,2 -o pid,ppid,comm
```

둘의 부모 PID가 0으로 나온다. `rest_init()`에서 0번이 둘을 만들었기 때문이다.

### 확인 문제

1. `local_irq_enable()`이 `timers_init()`과 `softirq_init()`보다 뒤에 있는 이유는?
2. 코드에 `__init`이 붙은 함수를 부팅이 끝난 뒤 호출하면 어떤 일이 생길 수 있는가?
3. initramfs 없이 부팅할 수 있는 조건은 무엇인가?

### 풀이

1. 인터럽트를 켜는 순간 타이머 인터럽트가 들어올 수 있다. 처리할 구조가 준비되어 있지 않으면 초기화하지 않은 데이터에 접근한다.
2. 그 메모리는 부팅 뒤 해제되어 다른 용도로 쓰일 수 있다. 잘못된 코드를 실행하거나 접근 오류로 멈춘다.
3. 루트 파일 시스템이 있는 장치의 드라이버와 파일 시스템이 커널에 내장되어 있고, LVM이나 암호화처럼 사용자 공간의 준비가 필요 없어야 한다.

## 4장 시스템 콜 {#ch4}

시스템 콜은 사용자 프로그램이 커널에 일을 부탁하는 정해진 입구다. x86-64 리눅스에는 약 380개가 있으며, 커널은 번호로 어떤 일인지 구분한다. 사용자가 조종할 수 있는 값이 커널로 들어오는 가장 큰 통로이므로 권한 검사와 입력 확인이 이곳에서 시작된다.

### 라이브러리 함수와 시스템 콜

`printf()`는 시스템 콜이 아니다. C 라이브러리 안에서 문자열을 만들고 버퍼에 모은 다음, 실제로 내보낼 때 `write` 시스템 콜을 부른다. `strlen()`처럼 커널이 전혀 필요 없는 함수도 있다. 반면 `write()`, `open()`, `fork()`라는 C 함수는 대응하는 시스템 콜을 감싼 얇은 포장이다.

C 라이브러리에 포장 함수가 없는 시스템 콜은 `syscall()`에 번호를 직접 넘겨 부를 수 있다.

```c
#define _GNU_SOURCE
#include <stdio.h>
#include <unistd.h>
#include <errno.h>
#include <string.h>
#include <sys/syscall.h>

int main(void)
{
    long pid = syscall(SYS_getpid);
    printf("getpid: %ld %d\n", pid, getpid());

    long rc = syscall(SYS_write, 1, (void *)1, 4);
    printf("bad pointer: rc=%ld errno=%s\n", rc, strerror(errno));

    rc = syscall(9999);
    printf("bad number: rc=%ld errno=%s\n", rc, strerror(errno));
    return 0;
}
```

리눅스 6.18.44에서 실행한 결과다.

```
getpid: 30562 30562
bad pointer: rc=-1 errno=Bad address
bad number: rc=-1 errno=Function not implemented
```

잘못된 주소 `1`을 넘겨도 프로그램이나 커널이 죽지 않고 `EFAULT`(Bad address)가 돌아왔다. 없는 번호를 부르면 `ENOSYS`(Function not implemented)다. 커널이 사용자가 준 값을 믿지 않고 확인하기 때문이다.

### 호출 규약

x86-64에서 사용자 프로그램은 레지스터에 값을 넣고 `syscall` 명령을 실행한다.

| 레지스터 | 내용 |
| --- | --- |
| `rax` | 시스템 콜 번호. 돌아올 때는 결과값 |
| `rdi`, `rsi`, `rdx`, `r10`, `r8`, `r9` | 첫 번째부터 여섯 번째 인자 |
| `rcx` | `syscall` 명령이 돌아갈 주소를 저장하며 덮어쓴다 |
| `r11` | `syscall` 명령이 플래그를 저장하며 덮어쓴다 |

일반 함수 호출은 네 번째 인자를 `rcx`에 넣지만, 시스템 콜은 `r10`에 넣는다. `syscall` 명령이 `rcx`를 덮어쓰기 때문이다. 셸코드를 작성할 때 자주 틀리는 부분이다.

번호는 CPU 구조마다 다르다. x86-64에서 `read`는 0, `sethostname`은 170이다. 표는 `arch/x86/entry/syscalls/syscall_64.tbl`에 있다.

### 커널로 들어가는 순간

`syscall` 명령을 실행하면 CPU는 링 0으로 바뀌고, 커널이 부팅할 때 등록해 둔 주소로 점프한다. 그곳이 `entry_SYSCALL_64`다.

```
SYM_CODE_START(entry_SYSCALL_64)
    swapgs                                  /* 커널용 GS로 바꾼다 */
    movq  %rsp, PER_CPU_VAR(cpu_tss_rw + TSS_sp2)
    SWITCH_TO_KERNEL_CR3 scratch_reg=%rsp   /* 커널 페이지 테이블로 */
    movq  PER_CPU_VAR(cpu_current_top_of_stack), %rsp  /* 커널 스택으로 */

    pushq $__USER_DS                        /* 사용자 레지스터를 저장 */
    pushq PER_CPU_VAR(cpu_tss_rw + TSS_sp2)
    pushq %r11
    pushq $__USER_CS
    pushq %rcx
    pushq %rax
    PUSH_AND_CLEAR_REGS rax=$-ENOSYS
    ...
    call  do_syscall_64
```

여기서 세 가지 일이 일어난다.

첫째, **스택을 바꾼다.** 사용자 프로그램의 스택 포인터는 믿을 수 없다. 사용자가 `rsp`에 아무 값이나 넣고 `syscall`을 실행할 수 있기 때문이다. 스레드마다 커널 전용 스택이 따로 있다.

둘째, **페이지 테이블을 바꾼다.** Meltdown 취약점의 대책인 KPTI가 켜져 있으면, 사용자 모드에서 쓰는 페이지 테이블에는 커널 메모리가 거의 들어 있지 않다.

셋째, **레지스터를 저장하고 지운다.** 돌아갈 때 복원하려면 저장해야 한다. 지우는 이유는 사용자가 넣은 값이 커널 코드의 추측 실행에 영향을 주지 않게 하기 위해서다. 저장된 값들은 `struct pt_regs` 모양으로 커널 스택에 놓인다.

### 번호에서 함수로

```c
__visible noinstr bool do_syscall_64(struct pt_regs *regs, int nr)
{
        add_random_kstack_offset();
        nr = syscall_enter_from_user_mode(regs, nr);
        ...
        if (!do_syscall_x64(regs, nr) && !do_syscall_x32(regs, nr) && nr != -1) {
                /* Invalid system call, but still a system call. */
                regs->ax = __x64_sys_ni_syscall(regs);
        }
        ...
        syscall_exit_to_user_mode(regs);
        ...
}
```

`add_random_kstack_offset()`은 시스템 콜마다 커널 스택의 위치를 조금씩 흔든다. 스택의 배치를 예측하는 공격을 어렵게 하려는 것이다. `syscall_enter_from_user_mode()`에서는 추적기(strace)와 seccomp가 끼어들 기회를 얻는다. seccomp 필터는 이 지점에서 실행되어, 허용되지 않은 시스템 콜은 본체에 도달하지 못한다.

번호의 범위를 확인하는 부분도 볼 만하다.

```c
unsigned int unr = nr;

if (likely(unr < NR_syscalls)) {
        unr = array_index_nospec(unr, NR_syscalls);
        regs->ax = x64_sys_call(regs, unr);
        return true;
}
```

음수를 부호 없는 수로 바꾸면 아주 큰 수가 되므로 비교 한 번으로 양쪽 범위를 모두 막는다. `array_index_nospec()`은 CPU가 비교 결과를 기다리지 않고 미리 실행하더라도 범위를 벗어난 값이 쓰이지 않게 한다. Spectre 계열 공격의 대책이다.

### 본체를 정의하는 매크로

시스템 콜의 본체는 `SYSCALL_DEFINE숫자` 매크로로 정의한다. 숫자는 인자의 개수다. `hostname testns` 명령이 결국 도달하는 곳이 다음 코드다.

```c
SYSCALL_DEFINE2(sethostname, char __user *, name, int, len)
{
        int errno;
        char tmp[__NEW_UTS_LEN];

        if (!ns_capable(current->nsproxy->uts_ns->user_ns, CAP_SYS_ADMIN))
                return -EPERM;

        if (len < 0 || len > __NEW_UTS_LEN)
                return -EINVAL;
        errno = -EFAULT;
        if (!copy_from_user(tmp, name, len)) {
                struct new_utsname *u;

                add_device_randomness(tmp, len);
                down_write(&uts_sem);
                u = utsname();
                memcpy(u->nodename, tmp, len);
                memset(u->nodename + len, 0, sizeof(u->nodename) - len);
                errno = 0;
                uts_proc_notify(UTS_PROC_HOSTNAME);
                up_write(&uts_sem);
        }
        return errno;
}
```

짧지만 시스템 콜이 갖춰야 할 순서가 모두 들어 있다.

1. **권한 검사**: 지금 프로세스가 이 자원을 바꿔도 되는가.
2. **값 검사**: 길이가 음수이거나 버퍼보다 크지 않은가.
3. **복사**: 사용자 메모리의 내용을 커널 메모리로 가져온다.
4. **잠금**: 다른 CPU가 동시에 바꾸지 못하게 한다.
5. **변경**: 실제 값을 바꾼다.
6. **결과 반환**: 성공이면 0, 실패면 음수 오류 번호다.

커널 취약점의 상당수는 이 중 하나가 빠지거나 순서가 잘못된 경우다. 길이 검사가 빠지면 버퍼를 넘어 쓰고, 잠금이 빠지면 경쟁 상태가 되며, 권한 검사가 빠지면 일반 사용자가 바꾸면 안 되는 것을 바꾼다.

### 사용자 포인터를 다루는 법

사용자가 넘긴 포인터에는 세 가지 위험이 있다.

**커널 주소일 수 있다.** 확인 없이 그 주소에 쓰면 사용자가 커널 메모리를 마음대로 바꾸게 된다. `access_ok()`가 사용자 공간의 범위인지 확인한다.

**연결되지 않은 주소일 수 있다.** 접근하면 페이지 폴트가 난다. `copy_from_user()`는 폴트가 나도 커널이 죽지 않고 복사하지 못한 바이트 수를 돌려주도록 만들어져 있다. 0이 아니면 `-EFAULT`를 돌려주는 것이 관례다.

**읽는 사이에 바뀔 수 있다.** 같은 프로세스의 다른 스레드가 메모리를 바꿀 수 있다. 커널이 길이를 한 번 읽어 검사하고, 사용할 때 다시 읽으면 검사한 값과 사용한 값이 다를 수 있다. 이것을 **이중 읽기**(double fetch)라 부르며 TOCTOU(time of check to time of use), 즉 검사 시점과 사용 시점의 차이로 생기는 결함의 한 종류다. 한 번만 복사하고 그 사본을 검사하고 사용하면 피할 수 있다.

```c
/* 잘못된 예: 길이를 두 번 읽는다 */
if (get_user(len, &uarg->len) || len > MAX)
        return -EINVAL;
if (copy_from_user(buf, uarg, sizeof(*uarg)))
        return -EFAULT;
memcpy(dst, src, buf->len);     /* 검사한 len과 다를 수 있다 */
```

### 돌아가는 길

`syscall_exit_to_user_mode()`는 그냥 돌아가지 않고 밀린 일을 확인한다. 다른 태스크에 CPU를 양보해야 하면 스케줄러를 부르고, 처리할 시그널이 있으면 처리한다. `Ctrl+C`를 눌렀을 때 프로세스가 실제로 종료되는 곳은 대개 이렇게 커널에서 사용자 모드로 돌아가는 경계다.

### vDSO: 커널에 들어가지 않는 시스템 콜

현재 시각을 묻는 `clock_gettime()`은 매우 자주 불린다. 커널은 시각 계산에 필요한 값과 작은 코드를 모든 프로세스의 주소 공간에 읽기 전용으로 붙여 둔다. 이것이 **vDSO**(virtual dynamic shared object)다. C 라이브러리는 이 코드를 일반 함수처럼 불러 모드 전환 없이 시각을 얻는다. 그래서 `strace`에 `clock_gettime`이 보이지 않을 때가 많다.

### 직접 해 보기

`hostname` 명령이 부르는 시스템 콜을 본다.

```bash
strace -e trace=sethostname unshare -Uru hostname testns
```

`strace`는 자식 프로세스까지 따라가려면 `-f`가 필요하지만, `unshare`는 같은 프로세스에서 `exec`로 `hostname`을 실행하므로 여기서는 없어도 된다.

어떤 시스템 콜이 얼마나 불리는지 통계를 낸다.

```bash
strace -c ls /usr/bin > /dev/null
```

### 확인 문제

1. `sethostname`에서 `len` 검사가 `copy_from_user()`보다 뒤에 있으면 어떤 결함이 되는가?
2. 커널이 사용자의 스택 포인터를 그대로 쓰면 왜 위험한가?
3. `copy_from_user()`로 구조체를 통째로 복사한 뒤 그 사본만 쓰면 이중 읽기가 생기지 않는 이유는?

### 풀이

1. 검사하기 전에 이미 버퍼를 넘어 복사하므로 막지 못한다.
2. 사용자 프로그램은 스택 포인터에 아무 값이나 넣을 수 있다. 커널이 그것을 그대로 쓰면 공격자가 정한 주소에 커널의 데이터를 쓰게 된다. 그래서 진입할 때 커널 스택으로 바꾼다.
3. 복사한 뒤 사용자가 원본을 바꾸어도 커널의 사본은 변하지 않는다. 검사한 값과 쓰는 값이 같다.

## 5장 프로세스와 스레드 {#ch5}

커널에게 프로세스와 스레드는 같은 자료구조다. 둘 다 `struct task_struct` 하나로 표현되고, 메모리와 파일 같은 자원을 다른 태스크와 공유하느냐만 다르다. 권한 정보와 namespace도 이 구조체에서 출발해 찾아간다.

### task\_struct

`include/linux/sched.h`의 `task_struct`에는 수백 개의 필드가 있다. 자주 만나는 것만 고르면 다음과 같다.

```c
struct task_struct {
        unsigned int            __state;       /* 실행 상태 */
        void                    *stack;        /* 커널 스택 */
        struct sched_entity     se;            /* 스케줄러용 정보 */
        const struct sched_class *sched_class;
        struct mm_struct        *mm;           /* 주소 공간 */
        pid_t                   pid;           /* 스레드마다 다른 번호 */
        pid_t                   tgid;          /* 프로세스 번호 */
        struct task_struct __rcu *real_parent;
        struct list_head        children;
        const struct cred __rcu *real_cred;    /* 남이 나를 다룰 때의 자격 */
        const struct cred __rcu *cred;         /* 내가 남을 다룰 때의 자격 */
        char                    comm[TASK_COMM_LEN];  /* 이름 */
        struct fs_struct        *fs;           /* 루트와 현재 디렉터리 */
        struct files_struct     *files;        /* 열린 파일 표 */
        struct nsproxy          *nsproxy;      /* namespace 묶음 */
        struct signal_struct    *signal;       /* 프로세스 단위 시그널 */
        struct seccomp          seccomp;
        struct css_set __rcu    *cgroups;
        ...
};
```

대부분이 포인터라는 점이 중요하다. 두 태스크가 같은 `mm`을 가리키면 메모리를 공유하고, 같은 `nsproxy`를 가리키면 같은 namespace 묶음을 쓴다.

커널 코드에서 `current`는 지금 이 CPU에서 실행 중인 태스크를 가리킨다. [4장](#ch4)의 `current->nsproxy->uts_ns->user_ns`는 "지금 시스템 콜을 부른 태스크의 namespace 묶음에서 UTS namespace를 찾고, 그것을 소유한 user namespace"라고 읽으면 된다.

### PID, TID, TGID

커널의 용어와 사용자 공간의 용어가 어긋나서 헷갈리기 쉽다.

| 사용자 공간의 말 | 커널의 필드 | 얻는 방법 |
| --- | --- | --- |
| 프로세스 ID | `tgid` | `getpid()` |
| 스레드 ID | `pid` | `gettid()` |

스레드가 하나인 프로세스는 두 값이 같다. 스레드를 더 만들면 새 태스크는 새 `pid`를 받고 `tgid`는 첫 스레드와 같다. 사용자 공간이 보기에 한 프로세스인 태스크들을 커널에서는 **스레드 그룹**이라 부른다.

PID namespace가 있으면 태스크 하나가 층마다 다른 번호를 가진다. 이를 위해 커널은 번호를 정수가 아니라 `struct pid`로 다룬다.

```c
struct upid {
        int nr;                       /* 이 층에서 보이는 번호 */
        struct pid_namespace *ns;     /* 어느 층인가 */
};

struct pid {
        refcount_t count;
        unsigned int level;           /* 층의 깊이 */
        ...
        struct upid numbers[];        /* 층마다 번호 하나 */
};
```

컨테이너 안에서 1번인 프로세스가 호스트에서는 30562번으로 보이는 이유가 `numbers[]` 배열이다.

### 태스크 만들기: fork, clone

`fork()`는 자신과 똑같은 프로세스를 만든다. 커널에서는 `fork`, `vfork`, `clone`, `clone3`가 모두 `kernel_clone()`으로 모인다. `fork`는 플래그가 없는 `clone`일 뿐이다.

```c
SYSCALL_DEFINE0(fork)
{
        struct kernel_clone_args args = {
                .exit_signal = SIGCHLD,
        };
        return kernel_clone(&args);
}
```

`kernel_clone()`은 `copy_process()`로 새 `task_struct`를 만들고, `wake_up_new_task()`로 실행 대기열에 넣는다. `copy_process()`는 자원마다 "복사할 것인가, 공유할 것인가"를 플래그로 정한다.

| 플래그 | 켜면 | 끄면 |
| --- | --- | --- |
| `CLONE_VM` | 주소 공간을 공유 | 복사(COW) |
| `CLONE_FILES` | 파일 표를 공유 | 표를 복사 |
| `CLONE_FS` | 현재 디렉터리와 루트를 공유 | 복사 |
| `CLONE_SIGHAND` | 시그널 처리기를 공유 | 복사 |
| `CLONE_THREAD` | 같은 스레드 그룹 | 새 프로세스 |
| `CLONE_NEWUSER`, `CLONE_NEWNET` 등 | 새 namespace를 만든다 | 부모의 것을 쓴다 |

`pthread_create()`는 위쪽 다섯 개를 모두 켠 `clone`이다. 스레드와 프로세스가 별개의 개념이 아니라 공유하는 정도의 차이라는 말의 뜻이 이것이다.

파일 표를 복사하더라도 표의 각 칸이 가리키는 `struct file`은 부모와 자식이 공유한다. 부모가 연 파일을 자식도 쓸 수 있고 파일의 읽기 위치도 함께 움직인다. 열린 파일이 프로세스의 경계를 넘어 전달되는 첫 번째 경로다. 두 번째 경로는 유닉스 소켓을 통한 전달이다.

### 쓰기 시 복사

`fork`가 부모의 메모리를 전부 복사하면 매우 느릴 것이다. 커널은 페이지 테이블만 복사하고 양쪽 모두 읽기 전용으로 바꾼다. 어느 한쪽이 쓰려고 하면 그때 페이지 폴트가 나고, 커널이 그 페이지만 복사한다. 이것이 **쓰기 시 복사**(COW, copy-on-write)다.

1,000개의 페이지에 값을 쓴 다음 `fork`하고, 자식에서 읽기와 쓰기의 폴트 횟수를 세는 프로그램이다. 헤더는 생략했다.

```c
static long faults(void)
{
    struct rusage u;
    getrusage(RUSAGE_SELF, &u);
    return u.ru_minflt;
}

int main(void)
{
    size_t page = 4096, n = 1000;
    char *p = aligned_alloc(page, page * n);

    long a = faults();
    for (size_t i = 0; i < n; i++)
        p[i * page] = 1;
    long b = faults();
    printf("first write: %ld faults\n", b - a);
    fflush(stdout);

    if (fork() == 0) {
        volatile char sum = 0;
        long c = faults();
        for (size_t i = 0; i < n; i++)
            sum += p[i * page];
        long d = faults();
        for (size_t i = 0; i < n; i++)
            p[i * page] = 2;
        long e = faults();
        printf("child read: %ld faults, child write: %ld faults\n", d - c, e - d);
        return 0;
    }
    wait(NULL);
    printf("parent still sees %d\n", p[0]);
    return 0;
}
```

리눅스 6.18.44에서 실행한 결과다.

```
first write: 1000 faults
child read: 0 faults, child write: 1000 faults
parent still sees 1
```

첫 줄은 메모리를 할당만 해서는 물리 메모리가 붙지 않는다는 것을 보여 준다. 처음 쓸 때 페이지마다 폴트가 한 번씩 났다. 자식이 읽을 때는 부모의 페이지를 그대로 보므로 폴트가 없고, 쓸 때는 페이지마다 복사가 일어났다. 자식이 2를 써도 부모는 여전히 1을 본다.

이 방식은 보안에도 중요하다. 2016년에 공개된 Dirty COW(CVE-2016-5195)는 COW 처리의 경쟁 상태를 이용해, 읽기만 가능한 파일의 내용을 일반 사용자가 바꿀 수 있게 한 취약점이었다.

### 프로그램 실행: execve

`execve()`는 새 프로세스를 만들지 않는다. 지금 프로세스의 내용물을 다른 프로그램으로 바꾼다. PID는 그대로고, 주소 공간은 버리고 새로 만든다. 셸이 명령을 실행할 때 `fork`로 자신을 복제하고 자식에서 `execve`를 부르는 이유다.

커널은 파일의 앞부분을 읽어 형식을 판단한다. `\x7fELF`로 시작하면 ELF 실행 파일로, `#!`로 시작하면 스크립트로 처리한다. ELF라면 코드와 데이터 영역을 주소 공간에 연결하고, 동적 링크된 프로그램이면 `ld.so`를 함께 올린 뒤 그쪽부터 실행한다.

권한이 바뀔 수 있는 지점이라는 것도 기억해야 한다. **setuid** 비트가 켜진 파일을 실행하면 유효 UID가 파일 소유자로 바뀐다. `sudo`나 `passwd`가 이 방식으로 root 권한을 얻는다. 커널은 `bprm_execve()`에서 새 자격 증명을 준비하고, 추적 중인지 다른 태스크와 자원을 공유하는지 확인한 다음에야 권한을 바꾼다.

`execve`를 해도 유지되는 것이 있다. 열린 파일(단, `O_CLOEXEC` 표시가 있으면 닫힌다), namespace, cgroup, seccomp 필터가 그렇다. `unshare`가 namespace를 먼저 만들고 `execve`로 명령을 실행하면, 그 명령이 새 namespace 안에서 도는 이유다.

### 상태

태스크의 상태는 `__state` 필드에 비트로 저장된다.

| 상태 | `ps` 표시 | 뜻 |
| --- | --- | --- |
| `TASK_RUNNING` | R | 실행 중이거나 CPU를 기다린다 |
| `TASK_INTERRUPTIBLE` | S | 사건을 기다린다. 시그널로도 깨어난다 |
| `TASK_UNINTERRUPTIBLE` | D | 사건을 기다린다. 시그널로 깨어나지 않는다 |
| `TASK_KILLABLE` | D | 위와 같지만 종료 시그널에는 깨어난다 |
| `__TASK_STOPPED` | T | `SIGSTOP` 등으로 멈췄다 |
| `EXIT_ZOMBIE` | Z | 끝났지만 부모가 결과를 가져가지 않았다 |

실행 중인 것과 실행을 기다리는 것이 모두 `TASK_RUNNING`이다. `kill -9`로도 죽지 않는 프로세스는 대개 D 상태다. 응답 없는 디스크나 네트워크 파일 시스템을 기다리는 경우가 많다.

### 끝내기: exit와 wait

`exit()`를 부르면 커널의 `do_exit()`가 자원을 하나씩 내려놓는다. 소스에서 순서를 뽑으면 이렇다.

```c
void __noreturn do_exit(long code)
{
        ...
        exit_signals(tsk);           /* 종료 중이라고 표시 */
        ...
        exit_mm();                   /* 주소 공간 */
        exit_sem(tsk);
        exit_shm(tsk);
        exit_files(tsk);             /* 열린 파일 */
        exit_fs(tsk);
        exit_task_namespaces(tsk);   /* namespace */
        ...
        cgroup_exit(tsk);
        exit_notify(tsk, group_dead); /* 부모에게 알림 */
        ...
}
```

"내려놓는다"는 말은 참조 횟수를 줄인다는 뜻이다. 다른 태스크가 같은 namespace를 쓰고 있으면 namespace는 남고, 마지막 사용자가 사라지면 해제된다. `unshare`로 만든 namespace가 명령이 끝나면 없어지는 이유다.

`task_struct` 자체는 바로 사라지지 않는다. 부모가 `wait()`로 종료 코드를 가져갈 때까지 남아 있는데 이것이 **좀비**다. 부모가 먼저 죽으면 자식은 PID 1이나 가까운 대리 부모(subreaper)에게 넘어가 정리된다.

### pidfd

PID는 재사용된다. 30562번에 시그널을 보내려는 순간, 원래 프로세스는 끝나고 다른 프로세스가 그 번호를 받았을 수 있다. **pidfd**는 특정 프로세스를 가리키는 파일 디스크립터로, 번호가 재사용되어도 엉뚱한 프로세스를 가리키지 않는다. `pidfd_open()`으로 얻고 `pidfd_send_signal()`, `setns()` 등에 쓴다.

### 직접 해 보기

두 셸의 공유 관계를 본다. 첫 명령은 스레드가 여러 개인 프로세스의 TID를 보여 준다.

```bash
ps -eLo pid,tid,comm | awk '$1 != $2' | head
```

```bash
grep -E 'Name|^Pid|Tgid|NSpid|Threads|Cap' /proc/self/status
```

PID namespace를 만들면 `NSpid`에 층마다 하나씩 번호가 나온다.

```bash
unshare -Urpf --mount-proc sh -c 'grep NSpid /proc/self/status'
```

`/proc`도 새 PID namespace의 것으로 바꿨기 때문에 여기서는 안쪽 번호만 보인다. 바깥 셸에서 같은 프로세스를 보면 두 개가 보인다.

### 확인 문제

1. 스레드 세 개가 있는 프로세스에는 `task_struct`가 몇 개 있는가? `tgid`는 몇 종류인가?
2. `fork` 직후 자식이 바로 `execve`를 한다면 COW가 특히 유리한 이유는?
3. 일반 사용자일 때 연 소켓을 user namespace에 들어간 뒤에도 쓸 수 있는 이유를 `files`와 `cred`의 관계로 설명하라.

### 풀이

1. `task_struct`는 3개이고 `tgid`는 1종류다.
2. `execve()`는 곧바로 주소 공간을 버린다. 미리 모두 복사했다면 쓰지도 않을 복사에 시간을 들인 것이 된다.
3. 열린 파일은 `files`에 있고 user namespace는 `cred`에 있다. user namespace에 들어가면 `cred`만 바뀌고 열린 파일은 그대로 남는다. 쓸 수는 있지만, 그 소켓이 속한 network namespace도 바뀌지 않는다.

## 6장 스케줄러 {#ch6}

스케줄러는 실행할 수 있는 태스크 중 다음에 CPU를 쓸 하나를 고른다. 일반 태스크에는 EEVDF라는 방식을 쓰며, 지금까지 자기 몫보다 덜 쓴 태스크 중에서 마감이 가장 빠른 것을 고른다.

### 풀어야 하는 문제

CPU 하나에 편집기와 동영상 인코더가 함께 돈다고 하자. 편집기는 대부분 키 입력을 기다리다가 가끔 아주 짧게 실행된다. 인코더는 쉬지 않고 계산한다. 인코더에게 CPU를 오래 주면 처리량은 좋아지지만 글자가 늦게 찍힌다. 자주 바꾸면 반응은 빨라지지만 전환 비용이 늘어난다. 스케줄러는 공평함, 반응 속도, 처리량 사이에서 균형을 잡아야 한다.

### 스케줄링 클래스

리눅스에는 스케줄러가 하나가 아니라 여러 개 있다. 우선순위가 높은 클래스에 실행할 태스크가 있으면 낮은 클래스는 기다린다. 6.18의 순서는 다음과 같다.

| 순서 | 클래스 | 용도 |
| --- | --- | --- |
| 1 | stop | CPU를 멈춰야 하는 커널 내부 작업 |
| 2 | dl | `SCHED_DEADLINE`. 주기와 마감이 정해진 작업 |
| 3 | rt | `SCHED_FIFO`, `SCHED_RR`. 고정 우선순위 실시간 작업 |
| 4 | fair | `SCHED_NORMAL`, `SCHED_BATCH`. 거의 모든 일반 프로그램 |
| 5 | ext | `SCHED_EXT`. BPF로 작성한 사용자 정의 스케줄러 |
| 6 | idle | 실행할 것이 없을 때 |

실시간 클래스의 태스크가 무한 루프에 빠지면 일반 태스크가 굶을 수 있다. 그래서 실시간 우선순위를 쓰려면 권한(`CAP_SYS_NICE`)이나 별도 제한값이 필요하다.

각 클래스는 함수 포인터 묶음인 `struct sched_class`로 구현된다. 스케줄러의 중심 코드는 클래스가 무엇이든 같은 방식으로 "다음 태스크를 골라라"라고 부른다. [2장](#ch2)에서 말한 함수 포인터 구조체의 예다.

### nice와 가중치

일반 태스크의 중요도는 nice 값으로 정한다. -20이 가장 중요하고 19가 가장 덜 중요하다. 커널은 이 값을 가중치로 바꾼다.

```c
const int sched_prio_to_weight[40] = {
 /* -20 */     88761,     71755,     56483,     46273,     36291,
 /* -15 */     29154,     23254,     18705,     14949,     11916,
 /* -10 */      9548,      7620,      6100,      4904,      3906,
 /*  -5 */      3121,      2501,      1991,      1586,      1277,
 /*   0 */      1024,       820,       655,       526,       423,
 /*   5 */       335,       272,       215,       172,       137,
 /*  10 */       110,        87,        70,        56,        45,
 /*  15 */        36,        29,        23,        18,        15,
};
```

한 단계의 비율은 약 1.25다. nice 0과 nice 1인 태스크 둘이 한 CPU를 다투면 1024 대 820이므로 약 55.5%와 44.5%를 받는다. nice 0과 nice 5라면 1024 대 335로 약 75%와 25%다. nice 값의 차이만 같으면 비율도 거의 같도록 만든 표다.

### 가상 실행 시간

공평함을 재는 자가 **가상 실행 시간**(vruntime)이다. 태스크가 실제로 실행된 시간을 가중치로 나눠 누적한 값이라고 보면 된다.

```
vruntime 증가량 = 실제 실행 시간 × 1024 / 가중치
```

nice 0인 태스크가 3ms를 실행하면 vruntime이 3ms 늘어난다. nice 5인 태스크가 3ms를 실행하면 3 × 1024 / 335, 약 9.2ms가 늘어난다. 덜 중요한 태스크의 시계가 더 빨리 간다. 모두의 vruntime이 비슷하게 유지되도록 고르면 가중치에 맞게 CPU가 나뉜다.

### EEVDF

6.6부터 일반 태스크의 선택 방식이 CFS에서 **EEVDF**(earliest eligible virtual deadline first)로 바뀌었다. 이름 그대로 두 단계로 고른다.

**자격이 있는가(eligible).** 전체의 평균 vruntime과 비교해 자기 몫보다 많이 쓰지 않은 태스크만 후보가 된다.

**가상 마감이 가장 빠른가.** 후보 중 마감이 가장 이른 태스크를 고른다. 마감은 다음과 같이 계산한다.

```c
static bool update_deadline(struct cfs_rq *cfs_rq, struct sched_entity *se)
{
        if (vruntime_cmp(se->vruntime, "<", se->deadline))
                return false;

        if (!se->custom_slice)
                se->slice = sysctl_sched_base_slice;

        /* EEVDF: vd_i = ve_i + r_i / w_i */
        se->deadline = se->vruntime + calc_delta_fair(se->slice, se);
        ...
        /* The task has consumed its request, reschedule. */
        return true;
}
```

`slice`는 한 번에 요청하는 실행 시간이다. 기준값은 0.7ms이고 CPU 수에 따라 커진다. slice가 짧으면 마감이 빨라져 더 자주, 더 짧게 실행된다. CPU를 받는 총량은 가중치로, 얼마나 빨리 반응하는지는 slice로 따로 조절할 수 있다는 것이 CFS와의 중요한 차이다.

작은 예로 따라가 보자. 가중치가 같은 A, B, C가 있고 vruntime이 각각 10, 12, 17이라고 하자. 평균은 13이다. C는 평균보다 많이 썼으므로 후보에서 빠진다. A의 slice가 6, B의 slice가 3이면 가상 마감은 A가 16, B가 15다. B가 먼저 실행된다. A가 더 적게 썼지만 B가 짧은 시간을 요청했기 때문이다.

### 언제 바뀌는가

태스크가 바뀌는 계기는 크게 두 가지다.

**스스로 양보한다.** 파일을 읽으려고 디스크를 기다리거나 잠금을 기다릴 때, 커널 코드가 상태를 바꾸고 `schedule()`을 부른다.

**빼앗긴다**(선점, preemption). 타이머 인터럽트가 왔을 때 slice를 다 썼거나, 더 먼저 실행할 태스크가 깨어났을 때다. 인터럽트 처리기가 바로 전환하지는 않는다. "다시 고를 필요가 있음"이라는 표시만 남기고, 사용자 모드로 돌아가거나 선점이 가능한 지점에 왔을 때 실제로 전환한다.

커널 코드가 실행 중일 때도 빼앗길 수 있는지는 설정에 따라 다르다. 스핀락을 잡고 있는 동안에는 선점이 금지된다.

### 문맥 전환

`__schedule()`은 다음 순서로 일한다.

1. 이 CPU의 **실행 대기열**(runqueue)을 잠근다.
2. 지금 태스크가 잠들어야 하면 대기열에서 뺀다.
3. `pick_next_task()`로 다음 태스크를 고른다.
4. `context_switch()`로 주소 공간과 레지스터, 커널 스택을 바꾼다.

같은 프로세스의 스레드끼리 전환하면 주소 공간을 바꿀 필요가 없다. 다른 프로세스로 전환하면 페이지 테이블을 가리키는 `CR3` 레지스터를 바꿔야 하고, 그 뒤 한동안 캐시와 TLB가 새 태스크의 내용으로 채워지느라 느려진다. 전환 비용의 대부분은 레지스터 저장이 아니라 이 간접 비용이다.

### 여러 CPU

실행 대기열은 CPU마다 따로 있다. 하나를 함께 쓰면 잠금 경쟁이 심해지기 때문이다. 대신 한쪽에만 태스크가 몰릴 수 있어 커널이 주기적으로 **부하 균형**(load balancing)을 맞춘다. 태스크를 다른 CPU로 옮기면 캐시에 있던 데이터를 다시 읽어야 하므로 무조건 옮기지는 않는다.

`taskset`으로 특정 CPU에서만 돌게 제한할 수 있다. 경쟁 상태를 실험할 때 두 스레드를 서로 다른 CPU에 고정하면 동시에 실행되는 조건을 만들기 쉽다.

### 직접 해 보기

같은 CPU에 nice 값이 다른 작업 둘을 올리고 비율을 본다. 두 번째 명령의 `top`은 `q`로 끝낸다.

```bash
taskset -c 0 timeout 30 sh -c 'while :; do :; done' &
taskset -c 0 nice -n 5 timeout 30 sh -c 'while :; do :; done' &
```

```bash
top -d 2
```

`%CPU`가 대략 75와 25로 갈리는지 확인한다. 데스크톱에서는 자동 그룹화 기능 때문에 같은 터미널 안의 작업끼리만 이 비율이 정확히 나타난다.

자발적 전환과 비자발적 전환의 횟수는 다음에서 본다.

```bash
grep ctxt /proc/self/status
```

### 확인 문제

1. nice 0과 nice 5인 태스크가 한 CPU를 나눌 때의 비율을 가중치 표로 계산하라.
2. 위 예에서 B의 slice를 5로 늘리면 A와 B 중 누가 먼저 실행되는가?
3. 경쟁 상태를 재현하려고 두 스레드를 하나의 CPU에 고정했다. 어떤 종류의 결함은 재현되고 어떤 종류는 재현되지 않겠는가?

### 풀이

1. 가중치가 1024와 335이므로 약 75.4%와 24.6%다.
2. B의 마감은 12 + 5 = 17이 된다. 둘 다 실행 자격이 있다면 마감이 16인 A가 먼저다.
3. 두 CPU가 동시에 접근해야 하는 결함은 나타나지 않는다. 선점이나 잠드는 지점에서 실행이 바뀌어 생기는 결함은 여전히 나타날 수 있다.

## 7장 인터럽트와 지연 처리 {#ch7}

인터럽트는 장치가 CPU에 "지금 봐 달라"고 보내는 신호다. 처리기는 하던 일을 끊고 끼어들기 때문에 최대한 짧아야 한다. 그래서 커널은 급한 일만 바로 하고 나머지는 뒤로 미루는 장치를 여러 개 둔다.

### 왜 필요한가

네트워크 카드에 패킷이 왔는지 알려면 CPU가 계속 물어보는 방법(폴링)이 있다. 패킷이 없을 때도 CPU를 쓰므로 낭비다. 인터럽트를 쓰면 CPU는 다른 일을 하다가 패킷이 왔을 때만 신호를 받는다.

반대로 패킷이 초당 수십만 개씩 오면 매번 끼어드는 비용이 더 커진다. 그래서 네트워크 스택은 둘을 섞는다. 첫 패킷은 인터럽트로 알고, 그 뒤 몰려오는 패킷은 인터럽트를 끈 채 폴링으로 거둬들인다. 이 방식이 NAPI다.

### 예외, 인터럽트, 시스템 콜의 구분

| 종류 | 원인 | 예 | 현재 태스크와의 관계 |
| --- | --- | --- | --- |
| 예외 | 실행한 명령 | 페이지 폴트, 0으로 나누기 | 관련 있음 |
| 하드웨어 인터럽트 | 장치 | 네트워크 카드, 타이머 | 대개 관련 없음 |
| 시스템 콜 | `syscall` 명령 | `read`, `write` | 관련 있음 |

x86에는 256칸짜리 **인터럽트 기술자 표**(IDT)가 있다. 예외와 인터럽트에는 번호가 있고, CPU는 그 번호의 칸에 적힌 처리기로 점프한다. 예를 들어 페이지 폴트는 14번이다. 표는 [3장](#ch3)의 `trap_init()`과 인터럽트 초기화 과정에서 채워진다.

### 인터럽트 문맥에서 하면 안 되는 일

인터럽트 처리기는 우연히 그때 실행 중이던 태스크를 멈추고 돈다. 여기서 두 가지 제약이 나온다.

**잠들 수 없다.** 잠든다는 것은 스케줄러를 불러 다른 태스크로 바꾸는 일이다. 인터럽트 처리기는 태스크가 아니므로 나중에 다시 골라 이어서 실행할 방법이 없다. 따라서 `mutex`를 잡거나, `GFP_KERNEL`로 메모리를 할당하거나, `copy_from_user()`를 부르면 안 된다. 메모리가 급히 필요하면 잠들지 않는 `GFP_ATOMIC`을 쓴다.

**`current`를 믿을 수 없다.** `current`는 끼어들어 멈춘 태스크를 가리킬 뿐 이 인터럽트를 일으킨 주체가 아니다. 인터럽트나 뒤에 나올 워크큐에서 `current`의 권한을 검사하면 엉뚱한 사람의 권한을 묻게 된다. 권한은 사용자의 요청을 직접 받은 시점에 검사하거나, 그때의 자격 증명을 저장해 두고 써야 한다.

### 위쪽 절반과 아래쪽 절반

그래서 처리를 둘로 나눈다. **위쪽 절반**(top half)은 인터럽트 처리기 자체로, 장치에 "받았다"고 답하고 필요한 최소한만 한다. **아래쪽 절반**(bottom half)은 나머지 일을 조금 뒤에 한다.

아래쪽 절반을 구현하는 방법은 여러 가지다.

| 방법 | 실행되는 곳 | 잠들 수 있는가 | 쓰는 곳 |
| --- | --- | --- | --- |
| softirq | 인터럽트가 끝난 직후 또는 ksoftirqd | 불가 | 네트워크, 타이머, RCU |
| tasklet | softirq 위 | 불가 | 오래된 드라이버. 새 코드에는 권하지 않음 |
| workqueue | 커널 스레드(kworker) | 가능 | 시간이 걸리거나 잠들 수 있는 일 |
| 스레드 인터럽트 | 전용 커널 스레드 | 가능 | 느린 버스에 연결된 장치 |

### softirq

softirq의 종류는 커널을 빌드할 때 고정된다. 앞에 있을수록 먼저 처리된다.

```c
enum
{
        HI_SOFTIRQ=0,
        TIMER_SOFTIRQ,
        NET_TX_SOFTIRQ,
        NET_RX_SOFTIRQ,
        BLOCK_SOFTIRQ,
        IRQ_POLL_SOFTIRQ,
        TASKLET_SOFTIRQ,
        SCHED_SOFTIRQ,
        HRTIMER_SOFTIRQ,
        RCU_SOFTIRQ,    /* Preferable RCU should always be the last softirq */

        NR_SOFTIRQS
};
```

같은 종류의 softirq가 여러 CPU에서 동시에 돌 수 있다. 그래서 자료를 CPU마다 따로 두거나 잠금을 써야 한다. 일이 너무 많이 밀리면 `ksoftirqd/0` 같은 커널 스레드로 넘겨 사용자 프로그램이 굶지 않게 한다. 네트워크 부하가 클 때 `top`에서 `ksoftirqd`가 올라오는 이유다.

### workqueue

workqueue는 함수와 데이터를 큐에 넣으면 `kworker` 커널 스레드가 나중에 실행해 준다. 프로세스 문맥에서 돌기 때문에 잠들 수 있다.

```c
static void my_work_fn(struct work_struct *work)
{
        /* 여기서는 mutex를 잡거나 GFP_KERNEL로 할당해도 된다 */
}

static DECLARE_WORK(my_work, my_work_fn);

/* 인터럽트 처리기 등에서 */
schedule_work(&my_work);
```

user namespace도 해제될 때 workqueue를 쓴다. `create_user_ns()`에 있는 `INIT_WORK(&ns->work, free_user_ns)`가 그 준비다. 마지막 참조가 어떤 문맥에서 사라질지 모르기 때문에, 잠들 수 있는 정리 작업을 kworker에게 맡긴다.

이 구조는 취약점의 온상이기도 하다. 큐에 넣은 일이 실행되기 전에 그 일이 쓸 객체가 해제되면 해제 후 사용(use-after-free)이 된다. 객체를 없애기 전에 `cancel_work_sync()`로 남은 일을 취소하고 실행 중인 일이 끝나기를 기다려야 한다.

### 시간 재기

커널에는 시계가 여러 개 있다.

- **jiffies**: 타이머 틱마다 1씩 늘어나는 카운터다. 1초에 몇 번인지는 `CONFIG_HZ`로 정하며 보통 250이나 1000이다. 대략적인 제한 시간에 쓴다.
- **hrtimer**: 나노초 단위의 정밀한 타이머다. `nanosleep()`이 이것을 쓴다.
- **clocksource**: 실제 시각을 읽는 하드웨어다. x86에서는 보통 CPU의 TSC를 쓴다.

사용자에게 보이는 시계도 종류가 다르다. `CLOCK_REALTIME`은 벽시계라 관리자가 바꾸면 뒤로 갈 수도 있다. `CLOCK_MONOTONIC`은 뒤로 가지 않으므로 경과 시간을 잴 때 쓴다. time namespace가 나누는 것은 `CLOCK_MONOTONIC`과 `CLOCK_BOOTTIME`이고, `CLOCK_REALTIME`은 나누지 않는다.

### 직접 해 보기

장치별로 CPU마다 처리한 인터럽트 횟수를 본다.

```bash
cat /proc/interrupts | head -20
```

softirq는 다음과 같이 본다. 네트워크를 쓰면서 `NET_RX`가 늘어나는 것을 확인한다.

```bash
watch -n1 cat /proc/softirqs
```

### 확인 문제

1. 인터럽트 처리기에서 `GFP_KERNEL`로 메모리를 할당하면 왜 안 되는가?
2. workqueue로 미룬 함수 안에서 `capable(CAP_NET_ADMIN)`을 부르면 누구의 권한을 검사하게 되는가? 결과는 어떻게 나오기 쉬운가?
3. 객체를 해제하기 전에 `cancel_work_sync()`를 부르지 않으면 생길 수 있는 일을 시간 순서로 써 보라.

### 풀이

1. `GFP_KERNEL`은 메모리가 부족하면 잠들 수 있다. 인터럽트 처리기에는 되돌아올 태스크 문맥이 없으므로 잠들 수 없다.
2. kworker의 권한을 검사한다. kworker는 root 권한이므로 대개 통과한다. 요청자의 권한은 일을 맡기기 전에 확인해야 한다.
3. 일을 맡긴다. 객체를 해제한다. 나중에 kworker가 해제된 객체의 함수를 실행한다. 해제 후 사용이다.

## 8장 동기화 {#ch8}

커널 코드는 여러 CPU에서 동시에 돌고, 언제든 인터럽트가 끼어들 수 있다. 공유하는 데이터를 보호하지 않으면 결과가 실행 순서에 따라 달라진다. 이런 결함을 경쟁 상태(race condition)라 하며, 커널 취약점 중에서도 찾기 어렵고 영향이 큰 편이다.

### 한 줄의 코드도 나뉜다

`count++`는 한 줄이지만 CPU는 읽기, 더하기, 쓰기의 세 단계로 실행한다. 두 CPU가 동시에 하면 한쪽의 증가가 사라질 수 있다. 두 스레드가 각각 100만 번씩 더하는 프로그램으로 확인할 수 있다. 핵심 부분만 적으면 다음과 같다.

```c
static volatile long plain;
static atomic_long safe;

static void *work(void *arg)
{
    for (int i = 0; i < 1000000; i++) {
        plain++;
        atomic_fetch_add(&safe, 1);
    }
    return NULL;
}
```

리눅스 6.18.44, CPU 4개 환경에서 두 번 실행한 결과다.

```
plain=1473228 atomic=2000000
plain=1598251 atomic=2000000
```

보호하지 않은 쪽은 200만이 되지 않고 실행할 때마다 다르다. 커널의 참조 횟수가 이렇게 틀리면, 아직 쓰는 사람이 있는데 객체가 해제된다.

### 어떤 상황이 동시에 접근하는가

커널에서 동시성은 네 곳에서 온다.

1. 다른 CPU에서 도는 코드
2. 같은 CPU에서 끼어든 인터럽트나 softirq
3. 선점되어 바뀐 다른 태스크
4. 내가 잠든 사이에 실행된 다른 태스크

어떤 도구를 써야 하는지는 이 중 무엇으로부터 보호해야 하는지에 달려 있다.

### 원자 연산과 참조 횟수

`atomic_t`는 증가, 감소, 비교 후 교환을 나눌 수 없는 하나의 동작으로 실행한다. 단순한 카운터라면 이것으로 충분하다.

객체의 수명은 보통 참조 횟수로 관리한다. 쓰는 사람이 생기면 1을 더하고, 다 쓰면 1을 빼고, 0이 되면 해제한다. 과거에는 `atomic_t`로 구현했는데, 더하기만 반복해 숫자가 한 바퀴 돌아 0이 되면 사용 중인 객체를 해제하게 만들 수 있었다. 지금은 `refcount_t`를 쓴다. 이 타입은 한계에 가까워지면 넘치지 않고 그 상태로 고정되며 경고를 남긴다. 메모리가 새더라도 공격 가능한 상태가 되는 것보다 낫다는 판단이다.

### 스핀락과 뮤텍스

**스핀락**(spinlock)은 잠금이 풀릴 때까지 제자리에서 돈다. 기다리는 동안 CPU를 쓰지만 태스크를 바꾸는 비용이 없다. 잠그는 시간이 아주 짧을 때 쓰며, 잡고 있는 동안 잠들면 안 된다.

**뮤텍스**(mutex)는 잠금이 잡혀 있으면 잠들어 기다린다. 잡고 있는 동안 잠들어도 되므로 시간이 걸리는 작업에 쓴다. 대신 인터럽트 문맥에서는 쓸 수 없다.

| 도구 | 기다리는 방식 | 잡은 채 잠들기 | 인터럽트 문맥 |
| --- | --- | --- | --- |
| `spinlock_t` | 돈다 | 불가 | 가능(변형 필요) |
| `struct mutex` | 잠든다 | 가능 | 불가 |
| `struct rw_semaphore` | 잠든다. 읽기는 여럿, 쓰기는 하나 | 가능 | 불가 |
| `seqlock_t` | 읽는 쪽이 다시 시도한다 | 쓰는 쪽 불가 | 가능 |
| RCU | 읽는 쪽이 기다리지 않는다 | 읽는 쪽 불가 | 읽기 가능 |

[4장](#ch4)의 `sethostname`에 나온 `down_write(&uts_sem)`은 읽기/쓰기 세마포어의 쓰기 잠금이다. 여러 프로세스가 동시에 hostname을 읽을 수는 있지만, 바꾸는 동안에는 모두 기다린다. 그래서 읽는 쪽이 절반만 바뀐 이름을 보는 일이 없다.

스핀락에는 인터럽트용 변형이 있다. 프로세스 문맥과 인터럽트 처리기가 같은 잠금을 쓴다면, 잠금을 잡은 순간 같은 CPU에 인터럽트가 와서 같은 잠금을 기다릴 수 있다. 인터럽트 처리기는 끝나지 않고 원래 코드는 재개되지 않는다. `spin_lock_irqsave()`는 잠그는 동안 이 CPU의 인터럽트를 꺼서 이 상황을 막는다.

### 교착 상태

두 태스크가 서로 상대가 가진 잠금을 기다리면 영원히 멈춘다.

```
CPU 0                  CPU 1
lock(A)                lock(B)
lock(B)  /* 기다림 */   lock(A)  /* 기다림 */
```

모든 코드가 항상 같은 순서로 잠그면 생기지 않는다. 문제는 수천만 줄의 코드에서 그 순서를 사람이 지키기 어렵다는 것이다. `CONFIG_PROVE_LOCKING`을 켜면 **lockdep**이 실행 중에 잠금 순서를 기록하고, 실제로 멈추지 않았더라도 순서가 뒤바뀐 적이 있으면 경고한다. 시험용 커널에 켜 두면 좋다.

### RCU

읽는 일은 아주 많고 바꾸는 일은 드문 데이터가 있다. 라우팅 표나 프로세스의 자격 증명이 그렇다. 읽을 때마다 잠그면 여러 CPU가 잠금 변수 하나를 두고 다투게 된다. **RCU**(read-copy-update)는 읽는 쪽의 비용을 거의 없앤다.

원리는 다음과 같다.

1. 읽는 쪽은 `rcu_read_lock()`과 `rcu_read_unlock()` 사이에서 포인터를 따라간다. 이름은 lock이지만 다른 사람을 기다리게 하지 않는다.
2. 바꾸는 쪽은 원본을 고치지 않고 **사본**을 만들어 고친다.
3. 포인터를 사본으로 한 번에 바꾼다. 이후에 읽는 쪽은 새것을 본다.
4. 바꾸기 전에 읽기 시작한 쪽이 모두 끝날 때까지 기다린다. 이 기간을 **유예 기간**(grace period)이라 한다.
5. 유예 기간이 지나면 옛것을 해제한다.

```c
/* 읽는 쪽 */
rcu_read_lock();
p = rcu_dereference(global_ptr);
if (p)
        use(p->value);
rcu_read_unlock();

/* 바꾸는 쪽 */
new = kmalloc(sizeof(*new), GFP_KERNEL);
*new = *old;
new->value = 42;
rcu_assign_pointer(global_ptr, new);
synchronize_rcu();      /* 유예 기간을 기다린다 */
kfree(old);
```

읽는 쪽이 `rcu_read_unlock()` 뒤에도 `p`를 계속 쓰면 해제된 메모리를 읽을 수 있다. 계속 쓰려면 보호 구간 안에서 참조 횟수를 올려야 한다. 이때 참조 횟수가 이미 0이면 실패하는 `refcount_inc_not_zero()`를 써야 한다. 0이 된 객체는 해제가 예약된 상태이므로 되살리면 안 된다.

`task_struct`의 `cred` 포인터에 `__rcu`가 붙은 이유가 이것이다. 자격 증명은 한번 설치되면 고치지 않는다. 바꾸려면 사본을 만들어 `commit_creds()`로 교체한다.

### 메모리 순서

CPU와 컴파일러는 성능을 위해 메모리 접근 순서를 바꿀 수 있다. 한 CPU 안에서는 차이가 보이지 않지만, 다른 CPU가 지켜보면 순서가 뒤바뀌어 보일 수 있다. 데이터를 먼저 쓰고 "준비됨" 표시를 나중에 썼는데, 다른 CPU에는 표시가 먼저 보이는 식이다.

잠금 함수에는 필요한 순서 보장이 들어 있으므로 잠금을 제대로 쓰면 신경 쓸 일이 적다. 잠금 없이 공유하는 코드에서는 `smp_store_release()`와 `smp_load_acquire()`의 짝이나 `rcu_assign_pointer()`와 `rcu_dereference()`의 짝을 쓴다. `READ_ONCE()`와 `WRITE_ONCE()`는 컴파일러가 접근을 나누거나 합치거나 없애지 못하게 하지만, 그것만으로 CPU 사이의 순서까지 보장하지는 않는다.

### 경쟁 상태가 취약점이 되는 방식

전형적인 형태는 "검사하고, 사용한다" 사이에 틈이 있는 것이다.

```c
/* 스레드 1 */                      /* 스레드 2 */
if (obj->ready)
                                    obj->ready = 0;
                                    kfree(obj->buf);
        use(obj->buf);
```

평소에는 틈이 아주 짧아 문제가 드러나지 않는다. 공격자는 틈을 넓힌다. 검사와 사용 사이에 사용자 메모리를 읽는 코드가 있으면, 그 메모리의 페이지 폴트 처리를 늦춰서 스레드 1을 원하는 만큼 멈춰 세울 수 있다. `userfaultfd`가 이 목적으로 자주 악용되어 지금은 일반 사용자가 커널의 폴트까지 처리하는 것을 기본으로 막는다.

### 직접 해 보기

위의 카운터 프로그램을 완성해서 CPU 하나에 고정했을 때와 비교한다.

```bash
gcc -O0 -pthread race.c -o race
```

```bash
./race; taskset -c 0 ./race
```

하나에 고정하면 오차가 크게 줄지만 0이 된다는 보장은 없다. 읽기와 쓰기 사이에 선점될 수 있기 때문이다.

### 확인 문제

1. 스핀락을 잡은 채 `copy_from_user()`를 부르면 안 되는 이유는?
2. RCU로 보호하는 객체를 바꾸는 쪽이 `synchronize_rcu()` 없이 바로 `kfree()`하면 어떤 결함이 되는가?
3. 권한 검사를 잠금 밖에서 하고 변경은 잠금 안에서 한다면 어떤 문제가 생길 수 있는가?

### 풀이

1. 사용자 페이지가 메모리에 없으면 복사 중에 잠들 수 있다. 스핀락을 잡고 잠들면 다른 CPU가 끝없이 기다릴 수 있다.
2. 아직 옛 포인터로 읽고 있는 쪽이 있을 수 있어 해제 후 사용이 된다.
3. 검사한 뒤 잠금을 얻기까지의 사이에 대상이나 소유자가 바뀔 수 있다. 검사한 객체와 바꾸는 객체가 달라진다.

## 9장 물리 메모리 할당 {#ch9}

커널은 물리 메모리를 4KB 페이지 단위로 관리하고, 큰 덩어리는 버디 할당기가, 작은 객체는 슬랩 할당기가 나눠 준다. 커널의 해제 후 사용(use-after-free)과 버퍼 넘침 취약점은 대부분 슬랩에서 일어나므로, 할당기의 동작은 공격과 방어를 이해하는 바탕이 된다.

### 페이지와 존

물리 메모리의 모든 페이지에는 `struct page`가 하나씩 있다. 페이지가 무엇에 쓰이는지, 누가 참조하는지를 기록한다. 4KB마다 64바이트가 필요하므로 16GB 메모리라면 관리 정보만 256MB를 차지한다. 그래서 커널 개발자들은 이 구조체를 키우지 않으려고 애쓴다. 요즘 코드에는 여러 페이지를 한 묶음으로 다루는 `struct folio`도 자주 나온다.

물리 메모리는 용도에 따라 **존**(zone)으로 나뉜다.

| 존 | 이유 |
| --- | --- |
| `ZONE_DMA` | 아래쪽 16MB만 접근할 수 있는 아주 오래된 장치용 |
| `ZONE_DMA32` | 32비트 주소만 쓰는 장치용. 4GB 아래 |
| `ZONE_NORMAL` | 나머지 일반 메모리 |
| `ZONE_MOVABLE` | 옮길 수 있는 페이지만 두는 영역. 메모리 제거나 큰 덩어리 확보에 쓴다 |

CPU 소켓이 여러 개인 서버에서는 소켓마다 가까운 메모리가 다르다. 이 단위를 **NUMA 노드**라 하고, 커널은 가능하면 지금 실행 중인 CPU와 가까운 노드에서 할당한다. 일반 PC와 가상머신은 대개 노드가 하나다.

### 버디 할당기

버디 할당기는 연속된 페이지를 2의 거듭제곱 개수로 나눠 준다. 지수를 **order**라고 한다. order 0은 1페이지(4KB), order 3은 8페이지(32KB), 최대인 order 10은 1,024페이지(4MB)다.

1페이지를 요청했는데 order 0이 비어 있고 order 2(4페이지) 덩어리만 있다고 하자.

```
order 2:  [ 0 1 2 3 ]
            반으로 나눈다
order 1:  [ 0 1 ] [ 2 3 ]     2-3은 order 1 목록에 남긴다
            다시 나눈다
order 0:  [ 0 ] [ 1 ]         0을 주고, 1은 order 0 목록에 남긴다
```

해제할 때는 반대로 간다. 0번을 돌려받으면 짝(buddy)인 1번이 비어 있는지 본다. 비어 있으면 합쳐서 order 1로 만들고, 다시 짝인 2-3을 확인한다. 짝의 번호는 페이지 번호의 비트 하나를 뒤집으면 나오므로 계산이 빠르다.

이 방식의 약점은 **외부 단편화**다. 빈 메모리가 총 1GB여도 흩어져 있으면 연속된 4MB를 줄 수 없다. 커널은 옮길 수 있는 페이지와 없는 페이지를 구역별로 모아 두고, 필요하면 페이지를 옮겨 빈 공간을 모으는 **압축**(compaction)을 한다.

### GFP 플래그

메모리를 요청할 때는 "어디까지 해도 되는가"를 함께 알려야 한다. 메모리가 부족하면 커널은 다른 페이지를 디스크로 내보내서라도 자리를 만들 수 있는데, 그러려면 잠들어야 하기 때문이다.

```c
#define GFP_ATOMIC      (__GFP_HIGH|__GFP_KSWAPD_RECLAIM)
#define GFP_KERNEL      (__GFP_RECLAIM | __GFP_IO | __GFP_FS)
#define GFP_KERNEL_ACCOUNT (GFP_KERNEL | __GFP_ACCOUNT)
```

| 플래그 | 잠들 수 있는가 | 쓰는 곳 |
| --- | --- | --- |
| `GFP_KERNEL` | 예 | 보통의 프로세스 문맥 |
| `GFP_ATOMIC` | 아니오. 비상용 메모리를 일부 쓸 수 있다 | 인터럽트, 스핀락을 잡은 상태 |
| `GFP_NOWAIT` | 아니오 | 실패해도 괜찮은 경우 |
| `GFP_KERNEL_ACCOUNT` | 예. 사용량을 cgroup에 기록한다 | 사용자의 요청으로 생기는 객체 |

마지막 플래그는 보안과 관계가 있다. 일반 사용자가 시스템 콜을 반복해 커널 객체를 끝없이 만들 수 있다면, 사용량을 기록하지 않는 한 메모리 제한을 피할 수 있다. 할당 실패 처리도 중요하다. `kmalloc()`은 실패하면 `NULL`을 돌려주므로 반드시 확인해야 한다.

### 슬랩 할당기

`task_struct`나 `cred` 같은 객체는 수십\~수천 바이트라서 페이지를 통째로 주면 낭비가 심하다. **슬랩 할당기**는 버디에게 받은 페이지를 같은 크기의 칸으로 나눠 관리한다. 예전에는 SLAB, SLOB, SLUB 세 구현이 있었지만 6.18에는 SLUB만 남아 있다.

용어는 세 개만 알면 된다.

- **캐시**: 같은 크기의 칸을 관리하는 단위. `kmem_cache`.
- **슬랩**: 캐시가 가진 페이지 묶음 하나. 여러 칸으로 나뉘어 있다.
- **객체**: 칸 하나.

빈 칸은 연결 리스트로 이어진다. 다음 빈 칸의 주소를 별도 장소가 아니라 빈 칸 안에 적어 둔다. 할당은 리스트의 맨 앞을 떼어 주는 일이고, 해제는 맨 앞에 붙이는 일이다. 그래서 방금 해제한 칸이 다음 할당에 바로 쓰이는 경우가 많다. 캐시 메모리에 남아 있어 빠르기 때문이다.

이 성질이 공격에 쓰인다.

1. 결함을 이용해 객체 A를 해제하되, A를 가리키는 포인터를 남긴다.
2. 크기가 같은 객체 B를 할당한다. B가 A의 자리를 차지한다.
3. 남아 있던 포인터로 A라고 생각하며 접근하면 실제로는 B를 읽거나 쓴다.

B의 내용을 공격자가 정할 수 있고 A의 같은 위치에 함수 포인터가 있었다면, 커널이 공격자가 고른 주소로 점프하게 된다.

### 전용 캐시와 kmalloc

자주 쓰는 객체는 전용 캐시를 만든다. `cred_jar`는 `struct cred`만 담는 캐시다. 그 밖에는 `kmalloc()`을 쓴다. `kmalloc()`은 8, 16, 32, 64, 96, 128, 192, 256, 512, 1K, 2K … 바이트처럼 크기별로 준비된 캐시 중 요청이 들어갈 가장 작은 것을 고른다. 100바이트를 요청하면 `kmalloc-128`에서 128바이트 칸을 받는다.

`kmalloc`은 서로 다른 종류의 객체가 같은 캐시를 나눠 쓰므로 위의 공격이 쉬워진다. 그래서 다음 방어가 들어 있다.

| 설정 | 하는 일 |
| --- | --- |
| `CONFIG_SLAB_FREELIST_RANDOM` | 빈 칸의 순서를 섞는다 |
| `CONFIG_SLAB_FREELIST_HARDENED` | 빈 칸 안의 다음 주소를 비밀값으로 가린다 |
| `CONFIG_RANDOM_KMALLOC_CACHES` | 같은 크기의 캐시를 여러 벌 두고 호출 위치에 따라 고른다 |
| `CONFIG_SLAB_BUCKETS` | 사용자가 크기와 내용을 정하는 할당을 따로 모은다 |
| `CONFIG_INIT_ON_ALLOC_DEFAULT_ON` | 할당할 때 0으로 채운다 |

어느 것도 결함 자체를 없애지는 않는다. 성공 확률을 낮추고 공격 단계를 늘린다.

### kmalloc, kzalloc, vmalloc, kvmalloc

- `kmalloc()`: 물리적으로 연속된 메모리. 내용은 초기화되지 않는다.
- `kzalloc()`: `kmalloc()`과 같고 0으로 채운다. 사용자에게 복사할 구조체는 이쪽이 안전하다. 채우지 않은 칸이나 정렬용 빈 바이트에 남은 예전 데이터가 새어 나가지 않기 때문이다.
- `vmalloc()`: 가상 주소만 연속이고 물리 페이지는 흩어져 있어도 된다. 큰 메모리에 쓴다.
- `kvmalloc()`: `kmalloc()`을 먼저 시도하고 안 되면 `vmalloc()`으로 넘어간다.

배열을 할당할 때는 `kmalloc(n * size)` 대신 `kmalloc_array(n, size)`를 쓴다. `n`을 사용자가 정할 수 있으면 곱셈이 넘쳐 작은 크기만 할당되고, 이어지는 쓰기가 버퍼를 넘어가기 때문이다. 이 함수는 넘침을 확인하고 `NULL`을 돌려준다.

### 직접 해 보기

order별로 빈 덩어리가 몇 개인지 본다. 왼쪽부터 order 0이다.

```bash
cat /proc/buddyinfo
```

슬랩 캐시의 목록이다. 관리자 권한이 필요하다.

```bash
sudo slabtop -o | head -20
```

```bash
sudo grep -E '^(cred|task_struct|kmalloc-)' /proc/slabinfo
```

`cred_jar`가 보이지 않으면 크기가 같은 다른 캐시와 합쳐졌을 수 있다. SLUB는 메모리를 아끼려고 특성이 같은 캐시를 합친다. 합쳐지면 다른 종류의 객체끼리 같은 슬랩을 쓰게 되므로 보안 면에서는 불리하다.

### 확인 문제

1. 300바이트를 `kmalloc()`으로 요청하면 어느 캐시에서 할당되는가? 낭비되는 바이트는 몇 개인가?
2. 스핀락을 잡은 채 `GFP_KERNEL`로 할당하면 평소에는 문제없이 동작하다가 가끔 멈출 수 있다. 이유는?
3. 해제한 객체의 자리를 공격자가 다시 차지하기 쉬운 까닭을 빈 칸 리스트의 동작으로 설명하라.

### 풀이

1. 512바이트 캐시에서 할당되고 212바이트가 남는다.
2. 메모리가 충분하면 잠들지 않고 바로 돌아온다. 부족해서 회수가 필요할 때만 잠들기 때문에 가끔 나타난다.
3. 최근 해제한 칸을 먼저 다시 내주기 때문이다. 캐시에 남아 있을 가능성이 높아 성능에 유리하지만, 같은 크기의 할당으로 그 자리를 다시 차지하기도 쉽다.
