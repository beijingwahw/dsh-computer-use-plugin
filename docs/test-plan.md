# 分层测试计划

分层计划用于选择 Node 测试范围。只有全量命令的 `[inventory]` 回执可用于覆盖率验收。分层命令输出 `[test-plan]`，包括通过、失败、跳过、待办、取消计数，并标明 `desktopEvidence=false`。

- `fast` 选取没有匹配到服务或契约规则的测试。分类仅供调度，无法保证耗时或隔离级别。
- `contract` 包含 `fast`，另加持久化、恢复、生命周期、模拟路由、证据校验，以及直接导入子进程或网络模块等测试。
- `real` 选取登记的服务集成测试。它们可以使用合成屏幕或在依赖缺失时跳过。判断真实桌面是否通过，需要另看对应平台的应用输入、拒绝、回读和清理报告。
- `all` 选择所有常规 `.test.ts` 文件，排除 `.tmp.test.ts`。基准文件 `.bench.ts` 仍由 `npm run bench` 单独执行。Python 用例另有独立清单。

查看计划而不执行测试

```powershell
npm run test:plan -- fast
npm run test:plan -- contract
npm run test:plan -- real
npm run test:plan -- all --files
```

执行某一层

```powershell
npm run test:fast
npm run test:contract
npm run test:real
npm run test:all
```

在文件头连续的单行注释内可独占一行写 `// @test-tier contract`。允许的文件分类为 `fast`、`contract`、`real`。重复或非法声明会阻止计划生成。`all` 仅用于选择全部文件。`counts` 显示互斥分类数量，实际运行范围以 `selectedFiles` 为准。

计划格式为 `dsh-test-plan/3`。每个常规测试文件记录路径、分类和 SHA-256 摘要。加载器、共享夹具和辅助脚本进入 `helpers` 清单，不计作独立测试。执行器将选中文件列表直接传给 `node:test.run`，每个文件在隔离进程运行。并发执行同一层无需共用临时文件，也无需把全部路径塞进命令行或环境变量。

结束时，报告器按文件对账并核对总计，执行器从磁盘重新编译计划。空范围、文件缺失或重复、汇总不一致和计划漂移都会导致失败。全量 Node 报告器同样比对开始和结束时的测试及辅助源码。Python 在发现前、执行前和执行后核对测试目录内全部 Python 源文件。摘要不涵盖目录外依赖、生产代码或两次采样之间发生后又撤销的修改。`npm run test:all` 仍走 `npm test` 的静态清单与全量报告流程。
