---
date: 2026-12-25
---

# 🚀 从 Laravel Horizon 到 Conductor：队列消费者的平均内存占用降低了 91%

有一段时间，给我们的 Laravel 项目加一个通知任务，最稳妥的做法就是给它开一条专用队列。谁也不希望用户等着收通知，前面却排着几百个导出任务。再给这条队列留几个常驻进程，至少不用担心它被导出拖住。

每个开发者都在解决自己手头的延迟问题。等到发布时，我们才发现，所有人预留的进程都要在同一个 Pod 里启动。即使大半队列是空的，光是把这些 PHP 进程跑起来，就要占去不少内存。

这让我们遇到了两个难题。发布时，集群明明还有空闲内存，却很难找到一个既放得下新 Pod、又满足反亲和性约束的节点。高峰期，哪怕只有导出队列积压，水平扩容也得把通知、同步等队列的进程一起复制一份。

三年里，我们先把一组消费者拆成两组，最后又用 Conductor 把它们合回一组。这一次，执行特点相近的 Job 共用进程池。迁移前后两个周三的同一时段，所有队列容器的内存占用合计平均从 117.23 GiB 降到 10.56 GiB。同期也清理了重复投递，后面会结合任务量看这组数据。

![2023 年至 2026 年 Laravel 队列消费者的扩容、拆分与合并时间线](../assets/laravel-queue-from-horizon-to-conductor/worker-timeline.svg)

## 当时为什么要拆 worker2

最早的部署名叫 `worker`。拆出第二组以后，大家才开始把原来的那组叫作 `worker1`。两组都用 Horizon，各自维护一份队列配置。

![原组扩容会复制整套配置](../assets/laravel-queue-from-horizon-to-conductor/worker-single.svg)

拆分之前，我们先试着把最占内存的几个队列分散到不同的节点上。

2023 年 9 月 8 日，我们统计过一次队列消费者的内存占用。原表有 38 个分组，记录了 158 条进程内存明细。把每组的明细重新相加，都能和表里的小计对上。下面按占用从高到低排列，分组名已匿名化。

| 消费分组 | 进程明细条数 | 内存合计（原表单位 m） | 占比 |
| --- | ---: | ---: | ---: |
| A | 33 | 5,048 | 26.8% |
| B | 16 | 1,707 | 9.1% |
| C | 13 | 1,402 | 7.4% |
| 其余 35 组 | 96 | 10,675 | 56.7% |
| 合计 | 158 | 18,832 | 100% |

当时主要看前三组，它们合计占了 43.3%。现在回头看，另外一个数字也很有意思。排名最后的 31 组，每组只有两条进程记录，内存合计却占了 35.3%。只看单个分组，很容易忽略这部分开销。

这份表只有一次采样，没记录进程的忙闲状态。进程明细条数和 Horizon 配置的进程上限是两回事。表里也没有注明内存采集方式，所以这里保留原单位，不拿它和后面的容器监控数据直接比较。

对照当天的 Git 提交，我们把 A、B 两组每个 Pod 的进程上限从 32 调到 12，C 组从 12 调到 4。副本数从 1 改成 3，再用 Pod 反亲和性把它们分散到不同节点。

拿 A 组举例。原来最多 32 个进程，改完是 12 × 3 = 36 个。单个 Pod 轻了，但集群里允许启动的进程反而多了 4 个。其他组也一样，哪怕一条队列每个 Pod 只留一个进程，扩到三个副本后，也得常驻三个。

同一天，单容器内存上限从 16 GiB 降到 8 GiB，过了两个多小时又调到 12 GiB。这里的上限决定容器能用多少内存。Kubernetes 调度时看的是资源请求量（requests），两者要分开看。

举个例子，假设新 Pod 请求 6 GiB 内存，三个节点各有 4 GiB 可分配，合起来有 12 GiB，仍然没有一个节点能接下它。我们用反亲和性避免多个大 Pod 挤在同一台机器上。如果设为硬约束，滚动发布时旧 Pod 还没退出，它所在的节点即使有足够余量，也可能被排除。

2024 年 8 月，一批同步任务跑了两个小时还没跑完。这次我们决定让耗时任务能独立扩容。9 月 11 日合入主线的改动增加了 `horizon.2.php` 和 `worker2`，把导入、导出、数据同步等任务分出去，同时把原来 `worker` 的内存上限从 16 GiB 调到 8 GiB。

![通知留在原组，导出等任务迁入 worker2](../assets/laravel-queue-from-horizon-to-conductor/worker-split.svg)

第二天又改回去了。

```diff
 limits:
   cpu: 4
-  memory: 8Gi
+  memory: 16Gi
```

9 月 12 日群里确实有人在排查导出失败，最初也怀疑是内存不够，但当时查了应用和 Pod，都没发现 OOM。现有记录无法确认这次调整和那次导出失败有关。

再看两份 Horizon 配置里 `maxProcesses` 的变化。

| 配置快照 | `maxProcesses` 配置项数 | 各项上限之和 |
| --- | ---: | ---: |
| 2024 年拆分前 | 43 | 294 |
| 拆分并清理后 | 32 | 82 |
| 2026 年集中迁移前 | 44 | 119 |

拆分的同时还合并了通知队列，删掉了停用的任务，也调低了部分进程上限。表里的 294 和 82 是配置值相加的结果，不能拿来当线上进程数。

两年后，配置项又从 32 个增加到了 44 个。如果每次有特殊需求就再拆一组，接下来还得维护第三份、第四份 Horizon 配置。

## 空闲的导出进程为什么不能发通知

举个例子，4 个通知进程全部在忙，还有 9 条消息待处理。旁边 4 个导出进程一个任务都没有。

![同一时刻忙碌与空闲的专用进程](../assets/laravel-queue-from-horizon-to-conductor/worker-idle.svg)

这 4 个进程只监听导出队列，通知再多也不会被它们取走。Horizon 能在同一个 supervisor 管理的队列之间调整进程数。我们当时为了隔离慢任务，给不同业务分别配了 supervisor，Kubernetes 扩容时又会把整个 Pod 复制一份。

其实，Laravel Horizon 已经支持让多个 Job 共用一条队列。两种通知都只发一次 HTTP 请求，放在一起很自然。可要是其中一种平时零星触发，月底却会一次投递几万条，另一种又要求几秒内送达呢？哪怕每条都只跑几十毫秒，排在队尾的通知也可能等很久。

## 从按业务分队列改成按资源需求分队列

要靠人工分好队列，写新 Job 的人得先弄清其他任务的耗时、峰值和时效要求，还得知道它们以后会怎么变。我们很难每次都判断准确。相比之下，单开一条队列就能把风险隔开。这样做对开发者最省心，代价却由整个集群长期承担。 后来我们把这部分判断交给了 Conductor。它根据历史耗时和内存占用给 Job 选择共享队列，开发者仍然可以显式指定优先级高的任务走 `critical`。

![按资源需求选择六类消费池](../assets/laravel-queue-from-horizon-to-conductor/worker-route.svg)

| 消费池 | 适合的任务 |
| --- | --- |
| `smart-default` | 普通短任务，或还没有足够画像的新任务 |
| `long-running` | 长时间运行的导入、导出 |
| `high-memory` | 内存峰值较高、需要控制同时执行数量的任务 |
| `high-cpu` | 计算密集型任务 |
| `io` | 主要时间花在等待外部响应的任务 |
| `critical` | 需要单独保障消费能力的关键任务 |

例如同步数据时交给调度器选择，已知耗时比较长的导出直接投递到 `long-running`。

```php
use Robin6750\LaravelConductor\Services\QueueSmartDispatch;

QueueSmartDispatch::dispatch(new SyncData($tenantId));

QueueSmartDispatch::dispatch(
    new ExportReport($tenantId),
    'long-running',
);
```

2025 年 11 月，我们开始用第一版 SmartQueue 验证这个想法。为了兼容已有业务，只改了少量投递入口。新任务可以用 Smart Dispatch，老代码照常往专用队列里发。结果一年以后，三组消费者还在同时运行。

![两条链路均由业务代码投递 Job。迁移前，业务指定的 Redis 专用队列由 worker1、worker2 消费，已接入 Smart Dispatch 的任务由 smart-worker 消费。迁移后，业务统一经 Smart Dispatch 投递到六类 Redis 通用队列，由 smart-worker 消费。](../assets/laravel-queue-from-horizon-to-conductor/worker-merge.svg)

12 月 16 日，`worker1` 和 `worker2` 平均占用 69.47 GiB 和 32.28 GiB，`smart-worker` 自己也要占 15.48 GiB。只迁几个 Job，旧队列的进程照样得留着。这也是这次决定把剩下的队列全部迁完的原因。

后来我们把调度、进程管理和监控面板抽成了 [Laravel Conductor](https://github.com/675076143/Laravel-Conductor)。

## Horizon 启动时到底会创建几个进程

2026 年 12 月，一次发布时 `worker2` 的容器刚启动就因为内存不足被终止了（OOM），连一个 Job 都没来得及执行。

之前碰到类似问题，我一般会先查有没有一次性加载几十万条数据的导出任务。这次连 `handle()` 都没进，先看了下 Horizon 启动了多少个进程。

当时用的是 Laravel Horizon v5.22.1。假设一个 supervisor 只管理一个进程池，配置如下。

```php
'balance' => 'auto',
'minProcesses' => 1,
'maxProcesses' => 10,
```

我一直以为空队列会先启动 1 个进程，等有积压以后再慢慢加到 10 个。看了下 [SupervisorCommand::start()](https://github.com/laravel/horizon/blob/v5.22.1/src/Console/SupervisorCommand.php#L86-L102)，这个版本会先调用 `scale()`，再进入 `monitor()`。首次启动的数量简化后是下面这样。

```text
首次请求启动数 = max(0, maxProcesses − 该 supervisor 已有的系统进程数)
```

新 Pod 里已有进程数是 0，第一次就会尝试启动 10 个进程。即使随后自动缩到 1 个，这 10 个进程也已经开始加载 Laravel 了。一个 Pod 里再配置几十个 supervisor，发布时的 CPU 和内存压力就可想而知了。

![新 Pod 首次请求启动的进程数](../assets/laravel-queue-from-horizon-to-conductor/worker-cold.svg)

我们在项目里替换了 Horizon 的启动命令。只对开启自动平衡的 supervisor 修改第一次调用 `scale()` 时用到的参数。

```php
$options = $supervisor->options;

if ($options->autoScaling()) {
    $minimum = count($supervisor->processPools) * $options->minProcesses;
    $this->input->setOption('max-processes', min($options->maxProcesses, $minimum));
}

parent::start($supervisor);
```

`minProcesses` 是每个进程池的最小进程数，所以这里还要乘以进程池数量。后续自动扩容仍然使用原来的上限。这个改法依赖当时版本的[启动流程](https://github.com/laravel/horizon/blob/v5.22.1/src/Supervisor.php)，升级 Horizon 时要重新确认。

## 🛠️ 迁移时碰到的两个问题

### 队列长度为 0，还能不能删

迁移时先改业务代码，让新任务走 Smart Dispatch。然后看旧队列还有多少任务。这里如果只看 Redis 的 `LLEN`，很容易漏掉两类 Job。

- 延迟执行的 Job 还在 `:delayed` 里，到期后才会进入待消费列表。
- 已经被消费者取走的 Job 还在 `:reserved` 里。如果进程异常退出，超时后还可能重新入队。

所以我们会继续保留旧消费者，确认旧版本不再投递、延迟任务已处理、执行中的任务已结束，再删除对应的 Horizon 配置。

### maxProcesses 设成 1 也可能并发执行

2024 年 11 月，群里有同事问，新加一个定时扫描的 Job，应该配在 `horizon.php` 还是 `horizon.2.php`？

他希望同一时间只有一个扫描任务在跑。按当时的做法，给这条队列单独配一个 supervisor，再设成 `maxProcesses = 1` 看起来就能满足要求。可他又问了一句，`worker` 以后还会不会加副本？

当时群里提到，`worker` 跑了 1 个 Pod，`worker2` 跑了 3 个。把 `maxProcesses` 设成 1，放在前者里恰好只有一个进程，放在后者里就可能有三个。以后只要调整副本数，这个假设就不成立了。

后来我们在租户配置更新上也遇到了这个问题。给专用队列设了 `maxProcesses = 1`，Pod 扩容后，同一租户的两次更新仍可能被不同进程同时执行。

我们需要的是同一租户串行，不同租户仍能并行。后来把这个约束放到了投递层。

```php
$key = "tenant-config:{$tenantId}";

QueueSmartDispatch::dispatchOrdered([
    new PrepareConfig($tenantId),
    new ApplyConfig($tenantId),
    new NotifyTenant($tenantId),
], key: $key);

QueueSmartDispatch::dispatchOrdered(
    new ReconcileConfig($tenantId),
    key: $key,
);
```

这里有两个不同的需求。第一组里 `ApplyConfig` 最终失败，后面的 `NotifyTenant` 要跳过。第二次投递的 `ReconcileConfig` 只需要等前一组结束，即使配置更新失败也要执行。单纯限制进程数表达不了这两种关系。

## smart-worker 也有启动问题

改完 Horizon 后看了一眼 `smart-worker` 的 Supervisor 配置，六个队列配了 47 个消费进程，另外还有 2 个进程负责记录任务画像。容器一启动，它们也会一起拉起来。

12 月 17 日先改了启动脚本，每批启动两个进程，间隔三秒。每个队列先启动一个，再轮到第二个。这样能把启动时的 CPU 压力摊开，但脚本跑完还是会启动所有进程。

后来改成 Conductor 自己管理进程。以一个最少 1 个、最多 10 个进程的队列为例，第一次启动 1 个，三秒以后如果积压已经消化完了，就不用再启动剩下的 9 个。

![三种启动策略的首次分配与后续调度](../assets/laravel-queue-from-horizon-to-conductor/worker-ramp.svg)

项目里每个 Pod 每轮最多启动 2 个进程，同一队列每轮最多增加 1 个。CPU 使用率达到容器上限的 85%，或者内存占用达到上限的 75%，就暂停增加超出最低配置的进程。具体实现可以看[调度循环](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/src/Console/Work.php)和[资源限制判断](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/src/Services/WorkerBudget.php)。

Pod 数量和 Pod 内的进程数可以分别调整。下面这张图里，Pod 数维持在 5 个，`smart-default` 建议从 41 个进程减到 35 个，`long-running` 则需要从 14 个加到 18 个。

![各 Pod 的进程数及配置上限](../assets/laravel-queue-from-horizon-to-conductor/worker-cluster.svg)

图中数据取自 [Conductor 示例面板](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/docs/screenshots/cluster.png)，每个单元格表示当前进程数和配置上限。下文的资源数据取自生产环境。

## 📊 实际减少了多少内存占用

12 月 18 日下线 `worker2`，22 日迁完 `worker1` 最后的默认队列，移除 Horizon。23 日由 Conductor 接管 Pod 内的进程管理。

![每日平均内存占用按部署分组](../assets/laravel-queue-from-horizon-to-conductor/worker-history.svg)

我们选了前后两个周三，比较同一个生产环境、北京时间 09:00 到 21:00 的资源用量。迁移前已经存在的 smart-worker 也算在内。

![迁移前后的内存占用、CPU 和 Pod 数](/assets/laravel-queue-from-horizon-to-conductor/worker-resources.svg)

图里用的是 Grafana 面板上的 `container_memory_working_set_bytes`。每次采样先把所有队列容器的值加起来，再算当天 09:00 到 21:00 的平均值。这个指标估算的是容器当前正在使用的内存，可能包含部分文件缓存，和 PHP 的 `memory_get_usage()`、Kubernetes 配置的内存上限是三回事。

| 指标 | 12 月 16 日 | 12 月 23 日 | 降幅 |
| --- | ---: | ---: | ---: |
| 平均内存占用 | 117.23 GiB | 10.56 GiB | 91.0% |
| 内存占用 P95 | 129.49 GiB | 17.46 GiB | 86.5% |
| 平均 CPU 使用量 | 1.815 核 | 0.355 核 | 80.5% |
| CPU 使用量 P95 | 3.48 核 | 1.35 核 | 61.2% |
| Pod 数中位数 | 24 | 4 | 83.3% |

两个时间段的平均内存占用相差 **106.67 GiB**。迁移后最高 23.93 GiB，迁移前最低 104.28 GiB。

12 月 18 日群里还提到一个问题。有些 Job 先投递到 Redis，等消费者执行 `handle()` 时才判断有没有事情要做。即使最后直接 `return`，消息也已经序列化、入队、出队了。

这次迁移期间我们也清理了重复投递。两个周三相比，成功消费记录少了 35.8%。按每万条成功记录折算，CPU 开销从约 1,971 核秒降到 600 核秒。任务构成也变了，16 日一类导出任务占了三分之一以上，23 日已经排不进前四。

所以 91% 是这次整体改造前后的差值。换一个项目接入 Conductor，不能直接套用这个比例。

## 发布时 CPU 还会不会跑到 30 核

12 月 18 日，平均内存已经降到 44.65 GiB，但按五分钟平均速率看的 CPU 峰值仍有 16.84 核，比 16 日的 14.50 核还高。要判断启动时发生了什么，五分钟太长了。

我们把采样步长缩短到 15 秒，按镜像识别发布。每当一张新镜像第一次出现在消费者的容器指标里，就从那个时刻往后看十分钟，取整组消费者的 CPU 峰值。

![九天内每五分钟段的 CPU 短时最高值](../assets/laravel-queue-from-horizon-to-conductor/worker-cpu-history.svg)

16 日三次发布的 CPU 峰值分别是 28.75、27.11 和 30.28 核。其中第二次发布过了 3 分 45 秒才达到峰值。

![13 次发布的峰值及出现时间](../assets/laravel-queue-from-horizon-to-conductor/worker-release.svg)

| 发布窗口 | 12 月 16 日 | 12 月 23 日 |
| --- | ---: | ---: |
| 观测到的新镜像切换 | 3 次 | 10 次 |
| 十分钟内整组 CPU 峰值的中位数 | 28.75 核 | 2.85 核 |
| 十分钟内整组 CPU 的最高值 | 30.28 核 | 10.06 核 |
| 前三分钟内，启动不足两分钟的 Pod 合计 CPU 最高值 | 18.31 核 | 3.00 核 |

23 日有一次发布直到第 9 分 30 秒才达到 7.20 核。发布期间也在消费正常业务，不能把这十分钟内的所有 CPU 开销都算到进程启动上。

![九天内有容器内存指标的 Pod 数量](../assets/laravel-queue-from-horizon-to-conductor/worker-pods-history.svg)

16 日发布前通常有 24 个 Pod，发布期间的峰值中位数是 44 个。23 日对应的数字变成了 4 个和 8 个。新旧副本依然会重叠，只是每次需要并存的进程少了很多。

副本数减少以后，滚动发布时新旧 Pod 同时运行的数量也少了。至于能不能取消 Pod 反亲和性约束，还要看单个节点上的 CPU 峰值、限流情况和其他服务的响应时间。

## ⚡ 协程消费：让一个 PHP 进程同时处理多条通知

前面我们解决了哪些 Job 可以共用一组进程。接下来再往进程里看一步。发送通知时，PHP 花了大半时间等 HTTP 响应。能不能趁这段时间，把下一条通知也发出去？

12 月 25 日，生产环境有 269 条通知在同一秒就绪，由同一个 PHP 进程处理，全部首次发送成功。单条执行耗时中位数为 921 ms，P95 为 1,042 ms。把每条的耗时加起来有 235.564 秒，从第一条开始到最后一条结束却只过了 **21.788 秒**。

![269 条通知在同一个 PHP 进程中的实际并发曲线](../assets/laravel-queue-from-horizon-to-conductor/coroutine-production.svg)

这张图是用每条 Job 的开始时间和执行耗时还原出来的。横轴从第一条开始执行算起，纵轴表示这个进程里有多少条通知已经开始执行、还没结束，包含等待网络响应的时间。

235.564 ÷ 21.788 ≈ 10.81，表示这段时间平均有 10.81 条通知同时在执行，最高 16 条。按完成量计算，这一批约为 **12.35 条/秒**。我们没有把这 269 条通知再串行发一次，所以不能据此说线上提速了 10.81 倍。

### 为什么用协程处理突发通知

先交代一下时间。内存对比用的是 12 月 16 日和 23 日的数据，这两类通知到 24 日才接入协程。前面那 91% 的降幅不能归功于这次改动。我们当时盯着的是另一项指标，通知发出去之前，要在队列里等多久？

当时一类通知的执行耗时 P95 只有 914 ms，排队时间 P95 却有 126 秒。按消息就绪时间分组，发现一天的任务集中在 22 个不同的秒里到达。平时加几个常驻进程没什么用，等开始积压再扩 Pod，又要等容器启动。

通知的主要开销是 HTTP 请求。给租户 A 发出请求后，原来的进程要等响应返回、记录发送结果，才会去取下一条通知。租户 B 的通知和 A 没有依赖，完全可以利用这段时间。

![四条独立消息在一个进程里串行执行与并发等待的区别](../assets/laravel-queue-from-horizon-to-conductor/coroutine-timeline.svg)

### 为什么 handle() 可以不改

这次接入的两类通知 Job 原本就各自处理一条消息。对这两个类，主要改动是加上 `CoroutineSafe`，原来的 `handle()` 没有改写成异步调用。下面把业务逻辑简化了一下。

```php
use Illuminate\Bus\Batchable;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Robin6750\LaravelConductor\CoroutineSafe;
use Robin6750\LaravelConductor\Services\QueueSmartDispatch;

final class SendTenantNotice implements ShouldQueue, CoroutineSafe
{
    use Batchable, Queueable;

    public int $timeout = 20;
    public int $tries = 2;

    public function __construct(public int $tenantId) {}

    public function handle(TenantNoticeService $notices): void
    {
        $notices->sendForTenant($this->tenantId);
    }
}

QueueSmartDispatch::batch([
    new SendTenantNotice(101),
    new SendTenantNotice(102),
])->dispatch();
```

`CoroutineSafe` 是开发者给消费者的声明，表示这个 Job 已经检查过，可以和其他实例共用一个 PHP 进程。PHP 不会因为多实现了一个接口就自动并发。

实际让出执行权的是 Swoole 的原生 cURL Hook。请求等待网络响应时，Swoole 可以切换到另一个协程，继续执行另一个 Job 的 `handle()`。响应回来，再从原来的调用位置继续。这里用的是 HTTP 模式，同步 PDO 查询和 PHP 计算依然会占用进程。

所以一个 Job 里即使有四次 HTTP 请求，原先按顺序调用的四次请求仍会按顺序执行。能重叠的是不同 Job 的等待时间。

### 进了 io 队列，为什么还是串行

接入时先碰到一个问题。单个 Job 能进 `io`，换成 `batch()` 就进了 `smart-default`。检查发现，批量投递方法给队列参数设置了默认值，路由器无法区分调用方没传队列和主动指定了默认队列。

[Conductor v1.12.0](https://github.com/675076143/Laravel-Conductor/releases/tag/v1.12.0) 修正了这一点。未指定队列时，非空批次里的 Job 全部实现了 `CoroutineSafe`，且不包含任务链，就会自动路由到 `io`。显式指定的队列仍然优先。

投递时的 Laravel Batch 和消费者一次并发执行的任务是两回事。举个例子，假设 Redis 里有下面五条消息，A 和 B 是不同的 Job 类，都支持协程。

```text
队头 → A1  A2  B1  A3  A4

进程 X 先领取 A1，再领取 A2
下一条是 B1，X 停止领取，开始执行 A1 和 A2
进程 Y 可以领取 B1，不需要等 X 执行完
```

[IoWorker](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/src/Queue/IoWorker.php) 用 Redis Lua 脚本原子地检查并领取队头消息。在 v1.12.0 中，协程任务的超时时间要显式设成 1 到 120 秒之间的整数。追加领取的 Job 必须同类、超时时间相同，而且不能带顺序键。X 不会取出 B1 再把它放回去，也不会越过 B1 去找 A3。普通 HTTP 模式下只取到一条，就直接走 Laravel 原来的执行流程。

图里的并发数为什么会反复下降？有一个容易忽略的原因。当前这组协程全部结束后，进程才会取下一组。哪怕只剩一个慢请求，也不会在其他协程结束时立刻补满。具体某个低谷还要结合队头消息和资源情况判断。

[包的默认并发上限](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/config/conductor.php)是 4，可以通过 `CONDUCTOR_COROUTINE_SLOTS` 调整。启用[资源预算](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/src/Services/WorkerBudget.php)后，每轮还要根据 CPU 和内存余量决定按上限、减半或只取 1 条。比如上限设成 16，实际这一轮可能只允许 8 条，队头也未必有 8 条符合条件的消息。

### 怎么判断协程生效了

第一次验证时，两条任务执行时间重叠，PID 也都是 18。仔细一看，两个 Pod 名不一样。

现在我们会先看面板里每轮允许取几条、实际取了几条、执行时最多重叠几条。只取到一条时，再看是队列空了、下一条不匹配，还是资源余量不足。需要复核时，就按 Pod UID、容器名和 PID 分组，用 Job 的执行区间交叉验证。

12 月 24 日 18 点到 19 点，两类通知的单进程并发峰值都是 4。第二天再看，峰值已经到了 16。下面是 25 日通知 A 的三个时间段，按执行开始时间分组。统计使用生产环境的成功执行记录，按执行 ID 去重，P95 取升序排列后第 ⌈0.95 × 样本数⌉ 个值。

| 北京时间 | 成功执行数 | 单进程并发峰值 | 执行耗时 P95 | 排队时间 P95 |
| --- | ---: | ---: | ---: | ---: |
| 11:00–12:00 | 2,158 | 12 | 1.098 s | 280.161 s |
| 12:00–13:00 | 516 | 8 | 0.990 s | 94.030 s |
| 13:00–14:00 | 269 | 16 | 1.042 s | 19.656 s |

第一行尤其值得看。单条通知执行时间只有一秒左右，已经有 12 条能同时执行，排队 P95 仍然超过了四分钟。第三行就是本节开头那一批，269 条消息同时就绪，最长的一条排队等了 20.685 秒。

这三个小时的任务量、到达时间和参与消费的进程数都不同，不能把排队时间的变化全部归因于并发数。要判断积压有没有改善，还得看同一批消息来了多少、多久能处理完，以及最早那条待处理消息已经等了多久。

### 确认、重试和租户隔离

每条消息仍然有自己的 UUID、确认和重试次数。一个请求返回 401，不应该导致其他已经成功的通知重新发送。不过这些协程仍然共用一个进程和本轮超时期限。进程退出后，未确认的消息可能再次执行，外部写操作仍然需要幂等保护。

我们做了一个隔离测试。四个模拟租户的请求按相反的顺序返回，其中一个先返回 401。测试保留真实 HTTP 客户端和中间件，模拟网络传输和写库，逐条核对域名、令牌、消息体和通知记录，确认只有收到 401 的租户刷新令牌并重试。

如果服务把当前租户或令牌存在可变的单例属性里，A 等待响应时，B 就可能改掉这份状态。给新的 Job 加上 `CoroutineSafe` 之前，我会先检查从 `handle()` 到 HTTP 客户端的整条调用链，尤其是跨请求共享的状态和跨网络等待的数据库事务。

### 本地对照实验

至于能快多少，我们做了一次可以重复的本地实验。先投递 12 条独立消息，每条消息顺序请求本地 HTTP 服务 4 次，服务端每次等待 30 毫秒。两组都只用一个 PHP 消费进程，从开始消费计时。

| 单进程并发上限 | 最大并发数 | 消费总耗时 | 吞吐量 |
| --- | ---: | ---: | ---: |
| 1 | 1 | 1,687.1 ms | 7.1 条/秒 |
| 4 | 4 | 631.4 ms | 19.0 条/秒 |

这次[本地实验](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/tests/coroutine-jobs.php)的吞吐达到原来的 **2.67 倍**。线上实际观察到的是任务重叠，生产提速幅度还需要在相近批量和负载下单独比较。

## 总结

这次最费时间的是确认哪些旧队列可以安全下线。SmartQueue 已经运行了一年，直到专用队列陆续停掉，内存占用才明显降下来。

现在再加一个普通 Job，开发者直接投递就行，调度器会根据实际运行数据调整它的去向。只有业务自己知道的约束，仍然要明确告诉系统，比如通知必须优先送达，或者同一租户的操作必须按顺序执行。这样，新加一个 Job 通常就不用再给每个 Pod 添一组常驻进程了。

---

### 统计口径及复现代码

- **资源对照**　同一生产环境，2026 年 12 月 16 日和 23 日，北京时间 09:00 至 21:00。包含两组旧消费者和共享组，排除 Web 与定时调度容器。先按时刻汇总，再计算均值和 P95。每个时间段有 144 个五分钟采样点。内存按 [Kubernetes 工作集定义](https://kubernetes.io/docs/tasks/debug/debug-cluster/resource-metrics-pipeline/#memory)统计，CPU 取 `rate(container_cpu_usage_seconds_total[5m])`。
- **发布峰值**　12 月 16 至 24 日每天同一白天窗口，按 15 秒步长读取 `irate(container_cpu_usage_seconds_total[5m])`。图上每五分钟保留一个最高值。Pod 按每个采样时刻有内存数据的 Pod 名称去重。每天只统计 09:00 以后首次出现的新镜像，共识别出 75 次切换。原镜像重启可能漏计，密集发布的窗口可能重叠。两个对照日各自的十分钟统计区间没有重叠。
- **历史限制**　早期方案和排查过程来自团队当时的讨论，部署配置以 Git 历史为准。2024 年和 2025 年抽查的历史窗口没有可用监控样本，无法还原当年的实际内存或 OOM 次数。
- **代码与实验**　[Laravel Conductor 源码与中文说明](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/README.zh-CN.md) · [协程消费原理与复现步骤](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/docs/coroutine-jobs.zh-CN.md)。测试含进程中断与消息恢复，请使用隔离的 Redis 实例和本地模拟服务。
