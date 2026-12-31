# 更新日志

按日期列出，每天写当天最后的版本号（网页页脚可看到当前版本）。版本号格式为“日期-序号”。

[English](CHANGELOG_en.md)

## 2026.12.31-282（2026-12-31）

### 修复

- 修复 BTA6 大赢家榜中玩法名有时因玩家昵称不同而漏译的问题。保留昵称、金额和名次，并按每局玩法使用已有译文或手改（#508）。
- 修复 BTA6 旧 FULL 的 17 种玩法标题错位。直接转换和回填原世界时，菜单、规则和统计按实际玩法显示。保留能核实的手改与批注，下注和记账方式不变（#489）。
- BTA6 战术无线电和足球菜单的确认消息会显示玩家所选的 English 或 Español。修正部分旧 FULL 译稿把语言入口和标题写成查看游戏规则的问题，保留可核对的手改（#495）。
- 修复《认可之书》回填后分类和语言确认被客户端词典覆盖的问题。按书内所选语言显示，保留可核对的手译和开书说明的分行方式（#503）。
- 修复《认可之书》中同名材料或书页只有部分译名时手译丢失的问题。回填多份稿件时优先保留可核对的原表顺序，避免把其他译文当作英文（#501）。
- 修复指南书拆行时漏提分号结尾的说明、合并空行及重复格式码的问题。回填时识别能核对的旧稿拆行设置，切换选项时保留原有译文并提示（#499）。
- 修复指南书回填时标题和按钮读到同名实体或其他书页译文的问题。核对原脚本与已标记的旧稿，保留独立手译和缺行回退，无法核对时提示检查原稿（#498）。
- 修复对指南书等脚本已组装的消息再次翻译时，标题、正文和按钮多套一层 rawtext 的问题。保留原有分组、样式和翻译参数的顺序（#497）。

## 2026.12.30-274（2026-12-30）

### 修复

- 修复 BTA6 旧 FULL 赌场指南、音乐开关及回执、语言选择和大赢家榜标题错位。保护可核实的回填手改，保留原按钮次序、设置和交易逻辑（#491）。
- 修复 BTA6 大赢家排行榜把玩家昵称当作颜色、物品或界面词条翻译的问题。保留姓名原文和原有的玩法、金额、排名及存档（#493）。

## 2026.12.29-272（2026-12-29）

### 修复

- 修复直接转换旧 FULL 版 BTA6 世界时将亏损显示成中奖、退回本金显示成亏损，以及幸运骰子下注选项和结算明细重复的问题。仅更正确认错位的词典内容，保留原有金额、倍率和手改（#488）。
- 修复 BTA6 旧译稿中筹码买卖方向、银行和保险库存取、收银员入口、金额提示及打包回执错位的问题。仅中文稿缺行时保留对应操作的原文和已有手改备注，交易逻辑不变（#486）。

## 2026.12.28-270（2026-12-28）

### 修复

- 修复 BTA6 赌场管理页的机器拾取开关显示反向、把启用写成已保存和保存后误播台词的问题。区分旧整包中的机器占用和禁止拾取提示，保留原有开关逻辑、权限与手改译文（#484）。
- 修复 BTA6 赌场角色在菜单、点位和旧整包对话中错用他人称呼或台词的问题。保留可核实的手改名称和备注，避免影响其他客户端语言（#481）。
- 修复 BTA6 旧译稿把规则、统计、赔率表按钮标成转盘说明的问题。缺行或再次导入时，避免将未下注选项误标为重建赌场（#480）。

## 2026.12.27-267（2026-12-27）

### 修复

- 修复 BTA6 旧 FULL 西语重复下注按钮显示购卡说明、赛马提交键和部分本局提示显示宾果规则的问题。提取稿能使用已有的重复下注译文并保留金额（#479）。
- 修复 BTA6 2.7.0 轮盘结算中单笔漏译，以及旧稿把红色、选号和分区写成实体、扑克牌或其他投注项的问题。保留已有的有效选项译文与手改，缺少选号译文时保留原文和号码（#477）。
- 修复 BTA6 旧译稿在钱包、待领取、职业和赌场界面把返回写成下注说明的问题。仅中文稿缺行时保留确定、返回和退出各自的旧键，已错位的已知原文仅在对应按钮上恢复（#475）。
- 修复 BTA6 仅中文稿缺行时未下注、重建及同组提示错用其他译文的问题。保留手改。旧导出已把另一项的原文填到错误位置时，能确认错位的重建、返回和未下注控件改用各自的作者原文（#473）。
- 修复 BTA6 旧 FULL 赌场菜单将重建、替换警告与返回显示成游戏说明的问题。发现冲突时恢复对应的作者原文，保留正常译文和确认流程（#471）。
- 修复 BTA6 回填旧双语稿后，六种游戏的未下注选项显示转盘赔率说明的问题。冲突的选项保留作者原文，手改内容仍保存在语言文件中（#469）。
- 修复 BTA6 导入旧 FULL 双语稿后，抛硬币亏损被显示为中奖的问题。亏损行沿用中奖的绿色粗体时，改用对应作者语言的亏损原文和实际金额，保留语言文件供修改（#467）。
- 修复 BTA6 转盘、美式轮盘、赛马与宾果共用菜单的近期记录、结算提示和卡号未沿用已有译文的问题。保留原始分行、数字和玩家名，缺译或输赢格式冲突时保留相应原文（#465）。
- 修复 BTA6 只回填 FULL 旧中文稿时，幸运转盘的绿色和紫色下拉标签仍显示西语的问题。保留已有手改，并在反复导入时沿用已确认的颜色键（#463）。
- 第七代家具摄影机的帧列表按存档显示帧名，重名的菜单按钮仍正常翻译。角色时间、停留和切镜状态分别使用已有译文（#461）。
- 第七代家具的摄影机编辑器回填双语文件时保留已保存和未保存的两套译文。使用原生界面时，空项目和所选帧正文会采用对应译文，场景名、帧名和角色组名保持原样（#459）。
- 修复成书中已有翻译键的页面因换行参数被整段提取为 JSON 的问题。保留原作者键，混合页只提取普通文字（#443）。
- 修复权限标签和方块放置方向被收进翻译表的问题。权限提示保留可直接使用的标签，独立显示的方向和名称仍可翻译（#441）。
- 修复 Canopy 的斜杠命令别名被误列为玩家聊天输入的问题。保留同文的聊天规则，命令注册和脚本事件处理不变（#440）。
- 修复部分旧地图把原版英文菜单和物品名补入其他语言的问题。对匹配 1.9.0.5 词表的资源包逐项核对键和值，保留作者改名和已有译文，重导时清理旧补全段中未改动的原版副本（#439）。
- 修正了对资源包缺键补全的说明，补充源语言、英文及其他语言的查找顺序和译稿回填测试。转换逻辑不变（#438）。
- 补齐《超维》中由函数发放的 Boss 装备、色盲辅助方块、管理员领取的桶和放置提示所用的名称，保留其他隐藏项的过滤规则（#437）。
- 攻城的王国菜单现在按英文源键归并内置多语言模板，保留各语言的参数、独有分支和单独编辑过的旧译文（#436）。
- 修复《认可之书》在改色、拼页和生成配方列表后无法显示译文的问题。将译好的语言文件放回原包后重新转换，缺译时沿用玩家所选的书内语言（#435）。

## 2026.12.26-248（2026-12-26）

### 修复

- 修复自定义附魔台中文模板、附魔名称和费用的显示，保留仅中文回填中的缺译位置及原有越南语（#434）。
- 修复月曾在此的终端标题、密码控件和配置说明。保留表单输入对象、事件名原文和历史译文的对应关系（#433）。
- 种子地图可按固定写入的中文名称搜索。输入别名表列出可搜索的地名和月曾在此各角色的对话条件，区分包含、精确匹配和大小写（#432）。
- 提取种子地图的群系名称，修复附近列表地名、距离和已访问地点的显示。固定写入简体中文时在地图栏位截断和补空格前应用译文（#431）。
- 启用脚本运行时和固定写入简体中文时，将自定义命令的帮助说明和回调返回消息写为纯文本译文。缺译或参数不匹配时保留原文（#430）。
- 识别旧版 execute 目标和三维坐标后的 say 台词，保留原执行者和命令前缀，回填世界译文时按补缺开关补回实际使用的原文（#429）。
- 修复标题副标题和表单提示使用属性简写时，注入运行时翻译会生成无效 JavaScript 的问题（#428）。

## 2026.12.21-241（2026-12-21）

### 修复

- 修复 BTA6 关闭运行时翻译并多次回填双语稿时，购房、银行和教程等多行文本丢失已有译文或错用另一种语言旧键的问题（#426）。
- 修复 BTA6 多次回填语言文件时，自动生成的段落前不断增加空行的问题。保留译者添加的空行和注释（#424）。

## 2026.12.20-239（2026-12-20）

### 修复

- 修复 BTA6 用背包切换足球时动作栏漏译的问题。提示和球名沿用已有译文，并保留其他 HUD 消息（#422）。
- 修复没有数据库文件的世界模板被误认成附加包的问题。保留 .mctemplate 下载后缀，并提示只处理包内容（#419）。
- 修复附加包和世界存档的多语言翻译表中，包名与简介行缺少末尾空白译文列的问题（#418）。
- 修复 BTA6 任务名改色或批量添加编号后，单独回填中文时丢失手改或串译的问题（#414）。
- 修复 BTA6 手机分类页的当前任务提示未使用已有译文的问题，保留任务名和提示的独立编辑（#413）。

## 2026.12.19-234（2026-12-19）

### 修复

- 修复 BTA6 任务列表中“贴身保镖”被同名实体覆盖，随后只回填中文时又退回原文的问题（#412）。
- 修复 BTA6 使用西语时，NPC 点设置把装备店显示成足球队的问题。该按钮使用装备店自己的译名（#409）。
- 修复 BTA6 双语稿改用仅中文回填时，足球、球衣与 NPC 设置菜单串用相邻译名的问题（#408）。
- 修复 BTA6 背包空间不足时现金和找零转存银行的提示漏译。两种情况分别显示实际转存金额（#403）。
- 修复 BTA6 装备商店与交易收据未沿用手铐物品译名的问题。物品编号、显示名声明和英西原名一致时，沿用该物品已有的译名（#402）。
- 修复 BTA6 仅中文回填缺行时警局与医院的名称或放置提示相互错用的问题。保留地点自定义译名，缺译项单独回退（#399）。
- 修复 BTA6 职业任务结算时工资提示未采用已有译文的问题。接近每日收入上限时，按实际到账金额显示（#398）。
- 修复 BTA6 出售列表未沿用购买页商品译名的问题。按同一物品编号显示名称，保留回款、图标和选择顺序（#397）。
- 修复 BTA6 西语职业菜单将警员显示为警察局的问题。缺少独立职业译文时，按钮与录用提示一致，保留职业原名（#393）。
- 修复 BTA6 商店购买和出售成功提示未使用已有译文的问题。保留商品名称、数量、金额和聊天前缀，兼容旧译文调整过的语序（#391）。
- 修复 BTA6 双语导出后只回填中文时商户目录、职业和商品名称错位的问题。咖啡馆、饮品、装备与家具保留各自的译文（#389、#394）。
- 修正 BTA6 西语食品在商店和送货箱里误用地点或家具名的问题。按商品 ID 核对显示名，保留手动修改、不同译法、价格和领取数量（#390）。
- BTA6 进入自定义地点时，保留地名并显示已有的地点说明译文。缺译时只回退对应的英语或西语说明，保留原有提示优先级和时长（#387）。
- 修复 BTA6 轮盘、转盘、赛马和宾果开局倒计时漏译，保留实时秒数、原始字典和已有译文（#384）。
- 回填 BTA6 仅中文历史语言时保留赌场平局后两套“开战”按钮译文及追加金额（#205）。
- 补全音乐播放器六处请求失败消息的连接与超时设置提示，保留原有命令、输入与历史键（#382）。
- 补全石界采石场和选项按钮、背包水箱液位及空弹弓的 23 个可见名称，保留原有隐藏占位与作者译文（#187）。
- 冒险工艺中拾取装有龙的宝珠时，补全缺失的物品名称，保留空宝珠的独立译文和原有描述（#187）。
- BTA6 球队加入通知可以在实际发送时使用旧译文，保留主客队名称与原有颜色（#205）。
- 导入脚本的顺序变化时，保留可确认来源的共享标题命令译文。多个旧稿无法区分时保留原稿并提示（#371）。
- BTA6 仅中文回填可复用犯规副标题及英西两种包围提示的旧译文，保留作者的颜色码（#205）。
- 为已指定创造栏分类但禁止命令获取的物品和方块补全缺失名称，保留原有命令限制（#187）。
- BTA6 仅中文旧稿中的球队加入通知可沿用原译文和队名后的绿色格式码（#205）。
- 补全地穴王国酿造材料及药水、漂泊世界存储盘及核心、更多生物钩爪发射后手持物的缺失名称（#187）。
- BTA6 市民对话和鸣笛消息可单独翻译台词，保留兽医姓名前的 ✚ 以及未登记的姓名（#199）。
- BTA6 地图、导航和护送目标支持六类新增默认地点，设置 GPS 的确认消息也可显示译名。自定义地名和坐标保持原样（#201）。
- 补全石界、漂泊世界存储界面以及资源蜜蜂合成与掉落中可见的隐藏物品名称（#187）。
- 载具工坊固定写入译文时，三个配对教学步骤的立体文字会显示已有译文（#171）。
- BTA6 双语回填时，购房、钱包和教程等 14 个属性的多行文本和分段可沿用原有中文（#205）。
- 脚本标题同时包含选择器和动态插值时，保留参数的求值顺序。遇到归属不明的同文译稿时保留原稿并提示核对（#354）。
- 天空岛可翻译生物群系标题和指南中的两个图解词，保留动态值和分隔空格（#219）。
- 天空岛的任务和成就表单可翻译显示内容，保留进度与领奖判断需要的标记（#218）。
- 石界和漂泊世界的箱子表单新增标题和附魔标签翻译，保留按钮标记与费用（#198）。
- 五号化合物重新导入译文时，保留学习进度的参数、跨行奖励和火把提示的颜色（#178、#179）。
- 载具工坊的缺料清单和朝向提示使用对应译名，自定义名称保留原样（#170）。
- 轻松建造的两处放置提示按当前建造模式显示译名（#170）。
- 冒险工艺的指南和法杖表单可以识别误作翻译键的文字，合法的动态键继续生效（#190）。
- 修复脚本命令中的私用区字符被误认为内部占位符而导致转换中止的问题。遇到冲突时保留原命令（#357）。

## 2026.12.16-196（2026-12-16）

### 修复

- Bedrock Reimagined 重新导入中文译文时，传送点隐私选项和图标各自沿用原来的译文（#355）。
- 关闭运行时注入时，含动态提示的脚本仍会翻译可独立处理的静态文本，动态调用保留原有参数（#351）。

## 2026.12.15-194（2026-12-15）

### 修复

- 灵魂工艺的幸运骰子会按所选效果显示对应译文，保留冷却提示和原有目标（#192）。
- 灵魂工艺回填旧语言文件时，附魔说明中的脚本译文不再被同名物品替代，缺行单独补回（#348）。

## 2026.12.13-192（2026-12-13）

### 修复

- 灵魂工艺仅回填中文时，缺少一条附魔提示不会再挪用相邻提示的译文（#347）。
- 灵魂工艺的收获提示会引用对应的实体名和独立的稀有度译文，保留原掉落和未知名称回退（#191）。
- “更多生物！”的输入表按方块列出树懒命名牌别名，排除仅用于识别药水效果的内部标识，保留方块查找和未知名称回退（#226）。
- Verity 输入别名表补上提问规范化和同义扩展，在末列区分原文、规范化后的匹配与数学运算，保留原有正则及回复键（#228）。
- Verity 不再把入口未加载的独立词库和输入规则列给译者。聊天共用的词条沿用原键，中文缺行和重新打包后也能保留已有译文（#227、#343）。
- 音乐播放器切换拆行方式后，反复回填仍能保留删除、排序和搜索各自的译文，结算页继续使用已翻译的整句或分行（#340）。
- 节奏游戏演奏时，实时判定词可按对应计数项单独翻译。保留原有颜色、对齐空格、按键和计分（#223）。
- 切换按换行拆分时，已翻译的播放提示继续使用原来的歌名和进度参数，避免重复显示或丢掉进度。未翻译的提示跟随当前设置（#337）。
- 保留管理页、下载进度和播放动作栏中的原始歌名，即使歌名和按钮同名。缺少歌名时仍翻译默认提示（#335）。
- 原生动态表单可显示翻译后的搜索提示、下载进度、节奏统计和下拉标签，同时保留原字符串读写、输入订阅和选项编号。修复仅中文回填缺行时下拉选项、滑块和开关与相邻控件串键（#223、#334）。
- 原生 CustomForm 的纯字符串标题沿用已有译文。修复同一表单仅回填中文时，长段未改文字、缺行和同名实体导致预设按钮、标题与说明串键的问题，保留输入和操作回调（#197、#332）。
- 移除音乐播放器翻译表误收的 HTTP 请求头，保留原始请求参数，修复分页等按钮在仅中文回填缺行后串用译文的问题（#224、#330）。
- 修复星际穿越追踪器的频道、开关通知和方向栏名称漏译。保留各语言和子包的独立名称、方向、距离及计分板行为（#213）。
- 修复星际穿越动态提示的具名参数匹配。倒计时、体温、追踪数量等沿用原有译文，缺译时各自回退（#213）。
- 修复星际穿越仅回填中文时，语言菜单说明缩短至一行或两行会丢失译文的问题（#325）。
- 修复星际穿越的语言选择菜单共用同一译文的问题。三个按钮可分别翻译，保留原有英语键和已编辑的选项（#212）。
- 为带有语言文件的资源子包补齐目标语言及声明。保留子包已有译文，并让星际穿越的三个语言选项沿用主包新增键（#211）。
- 漂泊世界署名页的成对装饰箭头不再被误判为脚本。tellraw 提取保留原符号、颜色和换行（#194）。
- 地穴王国的两处召唤名称可在人工翻译表中编辑。启用固定中文时，按实体 ID 和原名沿用对应译文，保留颜色、引号和生成参数（#225）。
- 命令方块通过 execute as 执行 say 时，转换后的 tellraw 会显示当前执行者。普通命令方块仍显示原来的名称（#229）。
- BTA6 轮盘下拉框现在沿用颜色、单双和分区的英西词条，缺译时只回退当前选项，数字区间和默认选择保持不变（#318、#199）。
- 修复 BTA6 双语导出后只回填中文时的菜单标题和按钮错位，保留游戏名、颜色与同名资源各自的历史译文（#316、#318）。
- BTA6 的重复下注、发牌、两档扑克盲注等金额按钮按英西词典显示。仅中文回填编号参数时，跟注与弃牌保留各自的历史键（#199、#315）。
- BTA6 剩余的骰子、纸牌、赛马等游戏菜单和柜台表单复用英西余额词条，保留金额、颜色及邻近行（#199）。
- BTA6 的帮派名及英西角色称谓可在内嵌包人工表中编辑。显示、刷新和实体重建保留颜色、星标与存档原名。仅中文回填缺少单个称谓时保留它的旧键（#203、#312）。
- 存档编辑器可以单独导出、导入内嵌包的人工翻译表。按文件、位置和原文核对，下载时写回包内脚本和结构，避免把包内记录误写到存档（#310）。
- 脑腐劫案的角色标签、携带提示、基地和传送带告示可在人工清单中编辑。固定简体中文保留玩家原名，兼容分行译文与独立角色名称（#203）。
- 随机品质的装备名可在人工清单中按材质、类别、单独名称和组合格式修改。固定简体中文沿用已有译文，保留颜色、自定义名称与原始分类数据（#203）。
- 安防工艺中由物品 ID 和名称拼成的标签现在可单独翻译名称。人工清单和固定简体中文均保留物品 ID 与编号，并沿用旧整行译文（#203）。
- 同一行为包中，读取脚本可从关联模块生成的物品说明还原编号，普通说明显示和既有译文保持不变（#305）。
- 人工翻译表可按实体类型编辑专用名字表和含玩家名的标签模板。固定写入中文时保留玩家原名，手工修改可恢复（#203）。
- 随机品质的装备检视消息按字段传入名称、稀有度、品质和宝石加成，保留效果图标、颜色、数值及物品标识（#301）。
- 修复随机品质固定写入中文时装备说明丢失效果图标、颜色或整段回退的问题。缺译只回退对应字段，末行装备数据保留原样（#230）。
- 把原始单行为包和完整的旧翻译资源包一起放回时，恢复同级双包布局及配对依赖，沿用翻译包的 UUID 和版本（#298）。
- 单行为包放回上次导出的语言文件后，即使全部脚本键都沿用，也会生成配套资源包并保留译文。无清单的同名翻译目录也会按原文匹配旧键（#296）。
- 补全终极连锁设置保存消息里带颜色的 On 标签，保留 Off 的现有译文和触发模式（#231）。
- 脑腐劫案的聊天前缀直接保留颜色码，兼容原有四参数译文，欢迎、失窃、购买及释放基地等消息不再把重名玩家当成物品或状态翻译（#216、#294）。
- 脑腐劫案动作栏按现有译文显示锁定、冷却、就绪状态及活动名称，保留余额、收益、栏位、活动倒计时和颜色（#217）。
- 脑腐劫案收藏表单保留每个角色的独立历史译名，缺译时沿用对应实体的译名或原文，后续条目不再错位（#290）。
- 行为包或世界模板已用语言键引用包名和简介时，按各自语言文件补齐目标语言及声明，保留原清单、现有译文和内容密钥（#193）。
- 修复咒术回战动作栏、菜单及界面回填时同名物品或实体抢占旧译文的问题，保留作者原有的名称引用和缺行时的独立回退（#287）。
- 修复咒术回战技能栏的名称、消耗及术式轮盘漏译。保留旧译文，按各语言的 UTF-8 字节数裁切和居中轮盘名称，不移动后续状态栏（#173）。
- 识别作者脚本中按索引联动的多语词库，保留切换与回退逻辑，仅导出其他脚本实际使用的共享词条，并保留已有译文（#222）。
- 修复石界和漂泊世界教程书正文显示翻译键名的问题。加入文本列表的动态翻译键会保持完整，客户端可按语言读取对应条目（#189）。
- 修复终焉之苍园等使用数组声明脚本 API 版本的行为包漏译任务物品描述的问题。保留房间名及描述旧键，离房和重置仍按原文识别物品。新旧行为包分别判断版本（#195）。
- 修复咒术回战学生证经验条、成就分类和列表提示漏译。首次生成摘要时先取各语言提示的首行再截断，已有摘要优先保留（#172）。

- 提取咒术回战成就弹窗的 Progress Complete 标题，保留动态分类和动作栏定宽数据（#174）。

- 修复五号化合物能力上限提示在档案页折行后回退英文的问题。玩家名即使与已有译文同名也会原样显示（#177）。

- 五号化合物精通指南现在可翻译动态生成的 Directions 标签，保留原数值与内部属性名（#175）。

- 修复五号化合物精通指南中 Laser Eyes 的射程和伤害主题仍显示英文的问题，保留原有升级数值与说明译文（#176）。

## 2026.12.10-142（2026-12-10）

### 修复

- BTA6 抛硬币的筹码与现金首行复用已有译文，保留原金额、重置码和换行。

## 2026.12.08-141（2026-12-08）

### 修复

- BTA6 抛硬币的输赢金额行复用已有译文，保留实派金额、损失及落面结果。
- BTA6 抛硬币的赔率行复用已有译文，取原游戏配置中的实际倍率。

## 2026.12.07-139（2026-12-07）

### 修复

- BTA6 抛硬币的结果行按实际落面复用正反面与结果译文，保留原色码和排版。

## 2026.12.06-138（2026-12-06）

### 修复

- BTA6 五种老虎机的中奖结果行复用已有译文，保留实际派彩金额、图案和排版。
- BTA6 幸运轮盘付费和免费旋转的中奖结果复用已有译文，保留实派金额与正文排版。
- BTA6 幸运轮盘的倍率行复用已有译文，并独立保留中奖金额的翻译和回退。
- BTA6 幸运轮盘的每日奖励结果复用已有译文，保留实发筹码和领取状态。

## 2026.12.05-134（2026-12-05）

### 修复

- BTA6 视频老虎机的百搭说明复用已有译文，保留图案名称与匹配规则。
- BTA6 头奖赔率表的分成说明复用已有译文，保留原百分比和三皇冠规则。
- BTA6 头奖赔率表的奖池金额行复用「超级头奖」译文，保留皇冠、倍率和原金额。
- BTA6 五种老虎机的当前下注行复用已有译文，保留原金额、色码和正文排版。
- BTA6 五种老虎机的余额首行复用筹码和现金译文，保留原金额格式及正文换行。

## 2026.12.04-129（2026-12-04）

### 修复

- BTA6 老虎机的旋转按钮复用已有译文，保留下注金额及按钮图标。
- BTA6 幸运轮盘的付费旋转按钮复用已有译文，保留免费再转和每日领取行为。
- BTA6 幸运轮盘正文的筹码和现金余额复用已有译文，保留金额、颜色及结果文案。
- BTA6 赌场个人统计的净盈亏行复用已有译文，保留金额的正负号和颜色。
- BTA6 赌场个人统计的游玩局数、胜场、负场和平局复用已有译文，保留原计数和颜色。
- BTA6 赌场个人统计的累计下注、累计派彩和单局最高奖金复用已有译文，保留金额格式和颜色。
- BTA6 赌场的加注按钮复用已有译文，保留当前下注金额、格式和图标。
- BTA6 三滚轮老虎机的赔率表复用已确认归属的图案名称译文，保留倍率和奖池金额。
- BTA6 三滚轮老虎机的奖励说明复用原有译文，保留图案与两个倍率的对应关系。

## 2026.12.03-120（2026-12-03）

### 修复

- BTA6 保镖目标的秒数倒计时使用已有译文，通用任务时限按原规则显示。
- BTA6 守卫岗位目标使用已有译文显示剩余秒数，保留原任务时限和奖酬规则。
- BTA6 钱包打包完成通知复用已有译文，保留总打包金额。
- BTA6 银行存取款的「全部」金额选项使用已有译文，保留金额和选项顺序。
- BTA6 银行交易记录复用已有交易类型译文，保留日期、金额和备注。
- BTA6 银行存取款成功通知复用已有译文，保留申请金额和通知顺序。
- BTA6 银行转账成功通知按收件人复用已有译文，保留金额和对方玩家名。
- BTA6 出租车地点进入提示支持为未登记地点显示已翻译的出行说明，并保留现有地名译文。
- BTA6 地点改名成功通知使用已有译文，保留玩家保存的名称。
- BTA6 新增地点通知复用已有译文，保留世界语言决定的默认地点名。
- BTA6 足球手球和断球解说复用已有译文，保留玩家名及原有解说节流。

## 2026.12.02-109（2026-12-02）

### 修复

- BTA6 士兵状态表单的「无指挥官」字段复用已有译文，缺译时沿用作者语言。
- BTA6 地图开场的欢迎打字动画逐帧显示已有译文，保留原时序和光标。
- BTA6 重生的医疗账单副标题复用已有译文，显示实际扣款金额。
- BTA6 解锁成就时，奖励副标题会使用已有译文并保留金额格式。
- BTA6 VIP 护送动作栏使用已有句式译文，保留地点原名、方向、距离和倒计时。
- BTA6 手机地图、GPS 与护送动作栏会翻译身份已核实的银行和警局，保留玩家自定义地名。

## 2026.12.01-103（2026-12-01）

### 修复

- BTA6 2.7.0 转换后的队伍按钮不再生成非法 JavaScript。备用标题、聊天和 HUD 五行面板保留原有显示行为与排版。
- BTA6 动态文案复用已有译文，包括工资、当前职业、HUD 日期、每日奖励、声望、录用通知、钱包拆钞、值班动作栏和升星通知。升星原因在确认原键归属时复用译文，无法确认时保留作者原文。
- BTA6 士兵表单保留翻译参数和作者语言回退。商店商品名称与价格一同显示时可使用已有译文，覆盖同 ID 物品和家具方块。
- 载具工坊 Ore UI 中确认用于只读显示的文本可进入本地化。可写字段和逻辑值保留原行为。
- 五号化合物的成就路由标记保留在译文之外，分号前的任务短语可复用译文。

## 2026.11.23-102（2026-11-23）

### 修复

- 五号化合物奖励说明的箭头或颜色变化后，先查找整句译文，再尝试拆分冒号标签。没有整句译文的动态数值标签仍按原规则翻译。

## 2026.11.23-101（2026-11-23）

### 修复

- 五号化合物的数值标签可单独翻译说明模板中的后缀，包括 `Depth`、`Distance`、`Ticks`、`Rings` 和 `Rise`。只登记实际参与占位符替换的说明表，沿用已有语言键。

## 2026.11.23-100（2026-11-23）

### 修复

- 五号化合物打开精通手册时，每个按钮的分段匹配会反复扫描整个脚本词库，触发 Watchdog 中断。运行时按片段开头筛选词库，顺序匹配句式，并且只翻译最终采用的参数。

## 2026.11.23-99（2026-11-23）

### 修复

- 升级说明中的冒号主题可单独翻译。跨脚本共用的主题沿用已有语言键，并在当前脚本登记，避免先打开升级界面时回退到英文。 ([#163](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/163))

## 2026.11.23-98（2026-11-23）

### 修复

- 只放回译文后再转换时，几千条纯文字的对齐会在每个格子上做词关联，浏览器主线程连续算几分钟，页面显示没有响应。长系列只按占位符和长度对齐，扫描中途把控制权交回页面 ([#162](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/162))

## 2026.11.23-97（2026-11-23）

### 修复

- 只放回译文后再转换时，每一条新句子都会把同一系列的旧键全部重算一遍。系列有几千条时，扫描会停在界面和脚本文件上。现在按序号就近认领，特征对不上的仍不认 ([#161](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/161))

## 2026.11.23-96（2026-11-23）

### 修复

- 适应者学习监控里，`% learned` 在换行被收成空格后把整行吞掉，`已学会` 跑到说明前面，进度条也不再单独一行。每一行自己能译完时保留原来的换行 ([#160](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/160))
- 挑战目标前面有颜色码时，`with … selected` 会把 `- Goal:` 吞进参数，译成“选中深潜时，- Goal: …”。去掉颜色码后再对，目标句和 `blocks swum underwater` 分开翻译 ([#160](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/160))
- 能力档案折页把连续空格收成一个，`DOSSIER 01 / ALL POWERS` 和 `Scroll to browse powers` 对不上，只剩末尾的 powers。句式再记一份收过空格的 ([#160](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/160))
- 档案一页从句子中间开始时，以句号分开的句子单独登记。同一行里已经写完的句子先翻译，跨到下一页的半句仍留在原文 ([#160](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/160))
- 动作栏状态 `ready`、学习监控的 `LOCKED` / `RETAINED` 会登记。进度条后面没有别的单词时，这个状态词也能对上 ([#160](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/160))
- 动作栏按技能名切掉消息开头时，`Blink` 会切进 `Blinked`，玩家看到 `ed 5 blocks!`。技能名后面必须是词边界 ([#160](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/160))

## 2026.11.23-95（2026-11-23）

### 修复

- 手册续页在标题后面加上 ` (continued)` 后，原来的标题对不上。括号里的词会登记，标题先按原文对上 ([#159](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/159))
- 能力档案按 62 列把空格换成换行，长说明被从句子中间切开。连续的非空行会用空格拼回去再对 ([#159](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/159))
- 适应者学习进度 `0% learned` 在百分号收进参数后，剩下的 `learned` 被当成不是句子。现在会登记 ([#159](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/159))
- 授权按钮前面的 `+ ` 让 `GRANT … to …` 对不上。前缀留下，后面的句子照常翻译 ([#159](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/159))

## 2026.11.23-94（2026-11-23）

### 修复

- 创造栏里隐藏、但名字带颜色码的物品（浩克技能物品 `Hulk · Calm Down` 等）会拿在手里给玩家看。这些名字现在照常提取，没有颜色码的技术物品仍然跳过 ([#158](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/158))
- 奖品说明后面拼的 ` · 300s` 让整句对不上。先翻译前面的说明 ([#158](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/158))
- 奖励行里的 `Lucky Shot - Luck 1` 在外层句式的参数里对不上。参数再翻译时不再被外层匹配挡住 ([#158](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/158))
- 带参数的句子里其余的 `%`（如 `train 20% → 80%`）不再写成 `%%`，自定义表单里不会画出两个百分号 ([#158](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/158))

## 2026.11.22-93（2026-11-22）

### 修复

- `prefix + "_seconds"`、`kind + "Push"` 这类贴在编号上的碎片被登记成句式（`%1$s_seconds`、`%1$sPush`）。没有空格的编号碎片不再登记 ([#157](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/157))
- 招式说明表的键名（如 `pull`、`push`）在数值行上显示成 `Pull`、`Push`。这些标签现在会登记，`Pull: 0.3` 能对上 ([#157](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/157))

## 2026.11.22-92（2026-11-22）

### 修复

- 挑战目标再被一条以句号结尾的 `- Goal:` 从句号处切开，后面的整句目标对不上自己的句式，留在原文里。句号改算进参数后再对一次 ([#156](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/156))
- `%1$s power`、`%1$s unlocked from this power` 这类短句式会从词中间切开按钮和说明（`About your power`、`Not unlocked from this power`）。整句已经登记时按整句对上 ([#156](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/156))
- 招式数值后面的 `health`、`blocks`、`seconds` 留在原文里。这些单位会登记，`3 health` 这种数值加单位能对上 ([#156](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/156))
- `How long {x} lasts before ending.` 要等运行时把 `{x}` 换掉才显示，带花括号的原文对不上。换成具体词之后按句式对上，换进去的词也登记 ([#156](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/156))
- 升级说明用 `I → II` 而不是阿拉伯数字时，冒号前的名称也会登记 ([#156](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/156))
- `${n}%` 写进带参数的译文后变成 `%%`，自定义表单里两个百分号都会画出来。这一个百分号留在参数里 ([#156](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/156))

## 2026.11.22-91（2026-11-22）

### 修复

- 自定义表单先把正文存起来、再交给真正的表单时，整段说明只登记成一条句式，短按钮名会把后面的句子吞掉。现在每一行说明单独登记，浅色背景把 `§8` 换成 `§7` 之后也能对上 ([#155](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/155))
- 技能动作栏把名字、技能名和 `§a [READY]`（或 `§7 [3s]`）拼成一行时对不上。状态文字会登记，整行按段翻译 ([#155](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/155))
- 挑战目标前面的 `- Goal:` 会把整句目标吞进参数；现在改用更具体的句式，目标说明不再留在原文里 ([#155](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/155))
- 人格按钮（如 `§aManiac challenges`）去掉颜色码后只剩一个小写词，以前不登记 ([#155](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/155))
- 升级说明用 `2 to 3` 或 `25 resource` 而不是箭头时，冒号前的名称也会登记，`Applies to:` 后面的名称能对上 ([#155](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/155))

## 2026.11.21-90（2026-11-21）

### 改进

- 低版本 `setLore` 不能用翻译键时，日志提示可用“固定写入简体中文” ([#138](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/138))

### 修复

- 写回 JSON 时 `1.0`、`0.0` 这类小数变成了整数，实体的 float 属性定义被游戏判为无效，后面的属性跟着失效（脚本报 “Property … does not exist”） ([#144](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/144))
- 作者把 `·` `→` 等换成 ASCII 后显示的句式文字、前面带序号的标题（如“01  Unstable Sneeze - Practice 1”）找不到译文 ([#143](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/143))
- 整页正文里一个句式把相邻几行吞进参数，显示串行；界面先把 `—` `·` `→` 换成 ASCII 再显示的文字找不到译文；代码截取升级说明冒号前半段再显示（“适用于：…”）时没有译文 ([#142](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/142))
- 脚本把标题、多段说明和结尾拼成一整页显示时找不到译文（如能力手册的“关于你的能力”“操作”页）；全大写标题、“标签: 数值”、用 `->` 代替 `→` 的文字也能找到了 ([#141](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/141))
- 自定义界面里通过 property_bag 显示的悬停文字（如饰品栏的“Face Slot”）没有列出来；现在列进需人工翻译 ([#140](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/140))
- 包作者自己用翻译键拼的消息（`{translate, with:["Wall"]}`），参数里的文字没翻译 ([#139](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/139))
- 消息里直接显示的槽位等 ID（`Slot: ${slot}`）没法翻译；现在登记成可翻译的词，判断用的 ID 不受影响 ([#139](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/139))
- `title … actionbar` 文字里的 `@s` 等选择器被当成文字写进 lang，游戏里不再显示玩家名 ([#138](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/138))
- 界面用 `$变量` 比较容器标题（如 `$temp_container_title = '…'`）时没识别，固定写入中文后自定义饰品栏界面失效 ([#138](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/138))
- 脚本用标题把数据发给自定义 HUD（界面按前缀判断、按字符位置截取）时被改成翻译键，界面读不出数据 ([#137](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/137))

## 2026.11.19-82（2026-11-19）

### 改进

- 资源包和行为包都有语言文件时，以资源包的为准（游戏显示文字只读资源包） ([#134](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/134))

### 修复

- 脚本里用 `%键名` 引用语言文件的消息（如 `§7%stats.total:`）被当成文字提取，写进 lang 后变成 `%%`，引用失效 ([#136](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/136))
- manifest.json 末尾多写了一个 `}` 时整个包被跳过（游戏能正常读取）；manifest 读不出来时日志会提示 ([#135](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/135))
- manifest 里直接写了包名 / 简介，lang 里又另有 pack.name 时，改以 manifest 为准，删掉原来的那一行 ([#134](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/134))
- 存档里改了物品自定义名称后，命令里按名字找掉落物的 `@e[type=item,name=…]` 没跟着改，导致地图逻辑失效 ([#133](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/133))

## 2026.11.18-78（2026-11-18）

### 新功能

- 新增更新日志；点网页页脚的版本号可以打开 ([#127](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/127))

### 改进

- 把缺失的键补全到其他语言文件时，带上英文文件里的分节注释和行尾说明，按原顺序排列 ([#132](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/132))
- 访问计数改用 Vercount（沿用不蒜子的数字）；服务没响应时显示 --，不再整块消失 ([#125](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/125))

### 修复

- 只用 `\r` 换行的 .mcfunction 文件导致存档自带包处理失败（Cannot read properties of null） ([#131](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/131))
- 命令里用下划线连起来的显示文字（如 “Spawnpoint_Save”）没有提取 ([#130](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/130))
- 只有标点的句子（“???”“...”）没有提取，各语言里显示不了对应的写法 ([#129](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/129))
- 书页超出字数限制时，存档处理报错“t is not a function” ([#126](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/126))
- 加网站图标，控制台不再报 favicon.ico 404 ([#124](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/124))

## 2026.11.17-70（2026-11-17）

### 新功能

- 英、日、韩、俄界面的工具名改为 Localizator for MCBE ([#119](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/119))
- GitHub 加了中英双语的 Bug 反馈模板 ([#121](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/121))

### 改进

- 注意事项、无法本地化的原因、编辑器类别和位置说明都按界面语言显示 ([#122](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/122))
- 计分板显示名单独成类，默认隐藏 ([#117](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/117))

### 修复

- 存档里改了实体名后，summon 命令里的名字参数没跟着改，导致地图逻辑断掉 ([#123](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/123))
- 导入翻译表时，没加引号的多行译文读不回来 ([#118](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/118))
- 勾了“只看未修改”时，导出的翻译表仍包含已改过的条目 ([#120](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/120))

## 2026.11.16-64（2026-11-16）

### 新功能

- 原版物品名对照表加入 17 种语言，非英文写的包也能匹配原版名 ([#115](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/115))

### 改进

- 需人工翻译导出时，相同原文合并成一行 ([#113](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/113))
- 调试输出识别更全；改了会坏的 ASCII HUD 字段不再列入需人工翻译 ([#116](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/116))

### 修复

- 先存进常量再 runCommand 的命令被误提取 ([#114](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/114))

## 2026.11.15-60（2026-11-15）

### 修复

- JSZip 改为随网站一起提供，避免网络波动时报“JSZip is not defined” ([#112](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/112))

## 2026.11.14-59（2026-11-14）

### 新功能

- 包作者自己的 localizeText(player, …) 会按玩家语言换成已有译文 ([#111](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/111))

### 改进

- 目标语言里和原文一模一样的句子移到待翻译段 ([#108](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/108))
- 选中标记、括号里斜杠分隔的小词逐段翻译；附魔 ID 对照表 ([#106](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/106), [#107](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/107))
- 对象键名做成的下拉选项也登记翻译 ([#109](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/109))

### 修复

- Molang 表达式、竖线分隔的数据记录、按键枚举被误提取 ([#105](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/105))
- 名称里 %键 引用的新键带冒号，游戏里显示成键名 ([#110](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/110))

## 2026.11.13-51（2026-11-13）

### 新功能

- 需人工翻译里相同原文合并成一行；存档改实体名时同步命令和脚本里按名字找实体的地方 ([#95](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/95), [#99](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/99))
- 战利品表 / 交易表里的成书页面换成翻译键 ([#92](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/92))

### 改进

- 物品 / 实体名复用已有键，不再生成 _1；item.x 与 item.x.name 合并成一个键 ([#96](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/96), [#97](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/97))
- 只放回译文 lang 重新转换时整体对齐上次的键，修复译文错位 ([#103](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/103))
- 换行警告折叠；不能生成的弹射物不再生成占位名 ([#98](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/98))
- 日志加“可能的版本上限” ([#94](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/94))

### 修复

- 库带来的文字（许可证、编译器报错、日志标签等）、命令字符串、只用来拼 ID 的参数被误提取 ([#93](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/93), [#101](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/101), [#102](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/102))
- 界面 text_tts 引用的变量、ID 列表做成的选项漏翻 ([#100](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/100), [#104](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/104))

## 2026.11.12-37（2026-11-12）

### 新功能

- 处理日志按界面语言显示（繁中 / 英 / 日 / 韩 / 俄） ([#84](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/84), [#90](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/90))
- 存档模式：列出 / 删除没启用、重复、无效的包和地图编辑工具；识别同一附加包的旧版本 ([#82](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/82), [#85](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/85), [#86](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/86), [#87](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/87))
- 顶栏加赞助按钮 ([#83](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/83))

### 改进

- lore 写成翻译键后，脚本读回时还原成原文，避免反复追加 ([#78](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/78))
- 命令方块 say / me 转 tellraw 时，发送者名也换成翻译键 ([#81](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/81), [#91](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/91))

### 修复

- 存档二次转换覆盖之前放回的翻译 ([#89](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/89))
- 存档物品 lore 的 (+DATA) 标记、装备栏位名、command 字段里的 function 命令被误提取 ([#80](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/80), [#88](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/88))
- 名字键带说明行时拼名字重复显示 ([#79](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/79))

## 2026.11.11-22（2026-11-11）

### 新功能

- 提取时给出最低可用游戏版本，版本信息附 manifest 版本号 ([#59](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/59), [#60](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/60))
- 内置原版名称对照表；支持把 ID 拼成英文名的脚本函数 ([#64](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/64))
- 再次转换沿用已翻译的 lang；需人工翻译下载后再改也能写回 ([#75](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/75))
- 导入翻译表后标记已修改；放回的 lang 里用不到的旧键自动删除 ([#77](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/77))
- /me 命令转 tellraw；世界名称可在编辑器里修改 ([#69](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/69))
- 展示框 / 荧光展示框里的物品与掉落物也提取 ([#61](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/61))
- “固定写入简体中文”选项（仅简体中文界面）：名字标签等只认纯文字的位置直接写中文 ([#74](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/74))

### 改进

- 翻译表补上包里已有、但目标语言还没译文的键 ([#67](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/67))
- 准星指向的方块名、界面悬停提示、任务界面与奖励物品名等漏翻 ([#72](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/72), [#73](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/73), [#76](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/76))
- RPG 类脚本：显示成 [object Object]、动作栏、物品描述、排版正文的颜色码 ([#62](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/62), [#65](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/65), [#66](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/66))
- 脚本字典条目沿用资源包 lang 里已有的同内容键 ([#63](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/63))

### 修复

- 小地图字形画导致脚本卡死（Watchdog hang） ([#56](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/56))
- 固定长度 ASCII HUD 里的文字被翻译导致显示错乱 ([#57](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/57))
- 语言文件里模板残留的无效条目；%% 写进 lang 时翻倍；隐藏方块名称漏提取 ([#58](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/58), [#68](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/68), [#70](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/70), [#71](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/71))

## 2026.11.10-13（2026-11-10）

### 新功能

- 界面改版：两栏布局、界面多语言、LED 访问计数 ([#50](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/50), [#51](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/51))
- 附加包需人工翻译的文字可在网页上改，或导出翻译表再写回 ([#49](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/49))
- 存档自带的行为包 / 资源包也提取（NPC 对话、函数、脚本） ([#45](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/45))
- 新选项：是否提取创造物品栏里不显示的物品 ([#55](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/55))
- README 改为使用说明，新增英文版与 MIT 许可证 ([#53](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/53))

### 改进

- 按语言分文件的脚本字典自动分离 ([#52](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/52))
- 调试输出、开发备注、内部标识不再提取 ([#54](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/54))

### 修复

- 再次转换已转换的包时重复注入、重复提取；存档二次转换覆盖之前的翻译包 ([#42](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/42), [#44](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/44), [#47](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/47))
- 自定义 NPC 实体的对话、New Recipe 提示漏翻；含 function / return 的英文句子被跳过 ([#43](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/43), [#46](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/46), [#47](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/47))
- 物品描述翻译键实测不支持仍列出；@attributes 键引用被误提取 ([#48](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/48))

## 2026.11.09-10（2026-11-09）

### 新功能

- 多个附加包一起转换时，文字按包写入各自的资源包 ([#39](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/39))
- 附加包里的结构文件可编辑 / 用翻译表导入 ([#40](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/40))
- 转换前选项：是否列出命令方块名称 ([#37](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/37))

### 修复

- 大存档（数千条待翻译）分析后页面卡死 ([#38](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/38))
- 三元分支里的文字、join 拼接的列表、技能面板属性行漏翻 ([#32](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/32), [#33](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/33), [#34](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/34), [#35](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/35))
- 拼出翻译键的模板被误提取 ([#36](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/36))
- 页面文件没加载完整时的报错提示；根目录结构包写回路径 ([#41](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/41))

## 2026.11.08-08（2026-11-08）

### 新功能

- 讲台书标题列入需人工翻译 ([#24](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/24))

### 改进

- 无法本地化报告去掉误报、技术标记和重复行 ([#29](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/29))

### 修复

- 按语言分开登记的脚本翻译字典没分开 ([#28](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/28), [#30](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/30))
- %键 引用、带重音字母的键名、event entity 等命令被当成文字提取 ([#25](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/25), [#26](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/26), [#27](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/27), [#31](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/31))

## 2026.11.07-21（2026-11-07）

### 新功能

- 首个版本：提取附加包里玩家可见的文字，生成多语言 lang ([#1](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/1), [#2](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/2))
- 合并脚本自带的多语言表，各语言译文写入对应 lang；导出玩家输入匹配表 ([#3](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/3), [#4](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/4), [#5](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/5), [#7](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/7), [#8](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/8))
- “世界存档”页面：提取告示牌、命令方块、NPC 文本并生成资源包 ([#9](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/9))
- 存档 NBT 编辑器：人工修改无法翻译的文字，导入导出翻译表，搜索与浏览；支持 .mcstructure 和玩家数据 ([#10](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/10), [#11](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/11), [#12](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/12))
- 成书正文、say / tell、首领血条名转成翻译键；成书超长自动分页 ([#13](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/13), [#14](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/14), [#17](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/17), [#19](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/19))
- 待翻译文本按类别勾选是否提取 ([#18](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/18))

### 修复

- 浏览器缓存导致新旧文件混用 ([#6](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/6))
- UI 标签显示键名、%1$s 与 %s 混用、缩进多行文本和拼进提示的参数漏翻 ([#1](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/1), [#20](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/20), [#21](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/21), [#22](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/22), [#23](https://github.com/zanesu154-rgb/tianji-turn-addon/pull/23))
