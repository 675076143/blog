---
date: 2026-12-25
---

# 从 117 GiB 到 10.6 GiB：我们为什么拆出 worker2，又把它撤掉了

2024 年 11 月，群里有同事问，新加一个定时扫描的 Job，应该配在 `horizon.php` 还是 `horizon.2.php`？

当时我们已经把 Laravel 的队列消费者拆成了两组。选哪一组，要先估算任务量和内存占用，还得知道线上各跑了几个 Pod。因为他只想让一个进程消费，连以后会不会扩容都得提前问清楚。

两年后，我们把这两份配置都删了。现在加一个 Job，一般只需要考虑它是长任务、计算密集型任务，还是大部分时间都在等外部接口。

我翻了下群聊和 Git 记录，从第一次给 `worker` 加副本，到最后只剩 `smart-worker`，前后用了三年多。

![2023 年至 2026 年 Laravel 队列消费者的扩容、拆分与合并时间线](../assets/laravel-queue-from-horizon-to-conductor/worker-timeline.svg)

## 当时为什么要拆 worker2

项目最早只有一个 `worker`，也就是后来大家说的 `worker1`。通知、导入、导出、数据同步等队列都在同一个 Deployment 里。

![原组扩容会复制整套配置](../assets/laravel-queue-from-horizon-to-conductor/worker-single.svg)

在拆出 `worker2` 之前，我们先试过给原来的 `worker` 增加副本。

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

拿 A 组举例。原来最多 32 个进程，改完是 12 × 3 = 36 个。单个 Pod 需要启动的进程少了，整个集群允许启动的进程反而多了 4 个。

同一天，单容器内存上限从 16 GiB 降到 8 GiB，过了两个多小时又调到 12 GiB。

2024 年 8 月 14 日，有同事反馈，一批配置同步任务跑了两个小时还没跑完。当时有人提议优化这几个 Job，我又把前一年那份表翻了出来。单个任务慢可以改代码，但队列越来越多，所有消费者放在同一个 Pod 里，申请的资源也越来越多，每次发布都要等很久。

这次我们决定把一部分队列单独部署。9 月 11 日合入主线的改动增加了 `horizon.2.php` 和 `worker2`，把导入、导出、数据同步等任务分出去，同时把原来 `worker` 的内存上限从 16 GiB 调到 8 GiB。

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

导出和通知的执行时间差很多，分开消费很合理。但两种调用外部 HTTP 接口的通知，仅仅因为业务不同，就需要各自常驻一组进程吗？

## 从按业务分队列改成按资源需求分队列

2025 年 11 月项目里已经有了第一版 SmartQueue。做法很简单，业务代码继续定义自己的 Job，投递时根据历史耗时、内存等信息选择队列，也允许业务显式指定。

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

当时为了兼容已有业务，只改了少量投递入口。新任务可以用 Smart Dispatch，老代码照常往专用队列里发。结果一年以后，三组消费者还在同时运行。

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

## 迁移时碰到的两个问题

### 队列长度为 0，还能不能删

迁移时先改业务代码，让新任务走 Smart Dispatch。然后看旧队列还有多少任务。这里如果只看 Redis 的 `LLEN`，很容易漏掉两类 Job。

- 延迟执行的 Job 还在 `:delayed` 里，到期后才会进入待消费列表。
- 已经被消费者取走的 Job 还在 `:reserved` 里。如果进程异常退出，超时后还可能重新入队。

所以我们会继续保留旧消费者，确认旧版本不再投递、延迟任务已处理、执行中的任务已结束，再删除对应的 Horizon 配置。

### maxProcesses 设成 1 也可能并发执行

回到开头那个定时扫描的例子。假设给这个队列设了 `maxProcesses = 1`，能保证同一时间只有一个任务在跑吗？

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

## 实际减少了多少内存占用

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

## Job 执行不到一秒，排队却要两分钟

12 月 24 日又看了下通知队列。这部分优化发生在上面的资源对比之后。

我们发现一类批量通知，**执行 P95 只有 914 毫秒，排队 P95 却有 126 秒**。把就绪时间按秒分组才发现，整整一天的任务集中在 22 个不同的秒里到达。平时队列很安静，一到发送时间就堆起一批。

这类任务的大部分时间都花在等 HTTP 响应上。不同租户之间没有依赖，能不能让同一个 PHP 进程在等待期间处理其他租户的通知？

![四个租户的通知依次等待和重叠等待](../assets/laravel-queue-from-horizon-to-conductor/coroutine-timeline.svg)

我们给两类通知 Job 增加了一个标记接口。下面是简化后的例子，业务服务沿用同步写法。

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

`CoroutineSafe` 是我们审查完任务和依赖之后给出的声明。真正让出执行权的是 Swoole 的原生 cURL Hook。当一个请求在等网络时，同一 PHP 进程可以开始处理另一条消息。在这次采用的 HTTP 模式下，同步 PDO 查询和 PHP 计算仍然会占住进程。

接入时发现单个 Job 能进 `io` 队列，批量投递却不行。原因是 `batch()` 的队列参数有默认值 `smart-default`，即使调用方什么都没传，路由器也会把它当成显式指定。

[v1.12.0](https://github.com/675076143/Laravel-Conductor/releases/tag/v1.12.0) 调整了这个逻辑。没有指定队列、批次中所有 Job 都实现了 `CoroutineSafe`，并且不包含任务链时，非空批次会自动进入 `io`。

进入 `io` 后还有一次判断。[消费者](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/src/Queue/IoWorker.php)只连续领取队头同类、同超时且满足条件的独立消息，默认最多四条。碰到不匹配的消息就停下，留给下一次消费。普通 HTTP 模式下，如果只拿到一条，就按原来的方式执行。

四条消息仍各自保留 UUID、确认和重试次数。某个租户请求失败，其他已成功的消息可以各自确认。进程崩溃后，尚未确认的消息仍可能重放，所以涉及外部写入的操作还需要幂等保护。

### 怎么确认协程真的生效了

第一次看到两条租户令牌刷新日志，执行时间重叠，PID 也都是 18。我以为已经并发了，仔细一看，两个 Pod 名不一样。

后来改成同时按 Pod、容器和 PID 分组，再看每个 Job 的开始和结束时间。两类通知在生产环境里都观察到了同一进程同时执行 4 个 Job。这个数据只能证明任务有重叠，不能说明吞吐量就提高了 4 倍。

至于能快多少，我们做了一次可以重复的本地实验。先投递 12 条独立消息，每条消息顺序请求本地 HTTP 服务 4 次，服务端每次等待 30 毫秒。两组都只用一个 PHP 消费进程，从开始消费计时。

| 单进程并发上限 | 最大并发数 | 消费总耗时 | 吞吐量 |
| --- | ---: | ---: | ---: |
| 1 | 1 | 1,687.1 ms | 7.1 条/秒 |
| 4 | 4 | 631.4 ms | 19.0 条/秒 |

这次[本地实验](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/tests/coroutine-jobs.php)的吞吐达到原来的 **2.67 倍**。线上实际观察到的是任务重叠，生产提速幅度还需要在相近批量和负载下单独比较。

相比基准测试，我更在意另一个用例。我们让四个模拟租户的响应倒序返回，再让其中一个先返回 401。测试保留真实 HTTP 客户端和中间件，模拟外部传输与写库。我们逐一核对请求域名、令牌、消息体和通知记录，并确认只有收到 401 的那个租户刷新令牌重试。

## 总结

这次最费时间的是确认哪些旧队列可以安全下线。SmartQueue 已经运行了一年，直到专用队列陆续停掉，内存占用才明显降下来。

以后再加一个 Job，我会先看它能不能用现有的队列。如果只是要求同一租户的操作按顺序执行，就按租户 ID 串行。如果确实有独立的超时、内存或优先级要求，再考虑单独分配进程。

---

### 统计口径及复现代码

- **资源对照**　同一生产环境，2026 年 12 月 16 日和 23 日，北京时间 09:00 至 21:00。包含两组旧消费者和共享组，排除 Web 与定时调度容器。先按时刻汇总，再计算均值和 P95。每个时间段有 144 个五分钟采样点。内存按 [Kubernetes 工作集定义](https://kubernetes.io/docs/tasks/debug/debug-cluster/resource-metrics-pipeline/#memory)统计，CPU 取 `rate(container_cpu_usage_seconds_total[5m])`。
- **发布峰值**　12 月 16 至 24 日每天同一白天窗口，按 15 秒步长读取 `irate(container_cpu_usage_seconds_total[5m])`。图上每五分钟保留一个最高值。Pod 按每个采样时刻有内存数据的 Pod 名称去重。每天只统计 09:00 以后首次出现的新镜像，共识别出 75 次切换。原镜像重启可能漏计，密集发布的窗口可能重叠。两个对照日各自的十分钟统计区间没有重叠。
- **历史限制**　早期方案和排查过程来自团队当时的讨论，部署配置以 Git 历史为准。2024 年和 2025 年抽查的历史窗口没有可用监控样本，无法还原当年的实际内存或 OOM 次数。
- **代码与实验**　[Laravel Conductor 源码与中文说明](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/README.zh-CN.md) · [协程消费原理与复现步骤](https://github.com/675076143/Laravel-Conductor/blob/v1.12.0/docs/coroutine-jobs.zh-CN.md)。测试含进程中断与消息恢复，请使用隔离的 Redis 实例和本地模拟服务。
