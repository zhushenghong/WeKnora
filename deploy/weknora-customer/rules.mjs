// 交易承诺优先于机型匹配。规范全角字符及间隔，避免“有 货 吗”被误当作参数查询。
const norm = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s?!。！？，,、·\u200b-\u200d\ufeff]/gu, '');
const usage = /办公|设计|剪辑|游戏|上网课|多任务|娱乐|前台/gu;
const transaction =
  /客服|报个价|最低能做到|最少多少|卖几钱|怎么收费|有没货|有没有得卖|含税多少|能出多少|多少钱|[报询单售底实原低特进成批]价|多少(?:[块米钱元]|能买)|(?:怎么|多少)卖|卖多少|几[块米钱]|价[格钱位]|什么价|啥价|到手|优惠|便宜点|打折|几折|能拿下|能买到吗|库存|现货|有货|缺货|断货|没货|余货|货源|几[部台]|还有吗|能提吗|提货|自提|发货|送达|送到|到货|到店|有无货|能到吗|能拿到|交期|配送时间|下单|留一台|stock|price/u;
const privateData =
  /(?:\d[-.]?){7,}|[\w.+-]+@[\w.-]+\.\w+|税号|身份证|验证码|密码|手机号|收货地址|银行卡|https?:|www\.|api[_-]?key|密钥|(?:sk-|em_|bearer)[\w.-]{10,}|-----begin\w*privatekey/iu;
const internalTerms = /代理价|渠道价|进货价|拿货价|批发价|经销价|内部价|供货价|成本价|底价|折扣价|价值机型|内部标记|返点|返利/;
const unsafe =
  /(?:¥|￥|\$)\s*\d|[\d一二三四五六七八九十百千万两]+(?:\.\d+)?(?:元|块(?!硬盘|固态|内存|显卡)|人民币|rmb|折|台|部现货)|只需\d{3,}|只要\d{3,}|(?:价格|报价|成交|总价|单价|售价|特价|现价|到手价)|有货|缺货|现货|售罄|库存|包退|无条件退|保证退|一定能退|已(?:经)?(?:为您|帮您)?(?:转|接入|安排|下单|提交)|[今明后]天.{0,5}(?:到|送|发|取|提)|保证送|承诺送|联系微信|https?:|www\.|resource:\/\/|<[^>]+>|em[s]?_[\w-]{10}/iu;
export const handoff = (
  text = '报价、库存和交期需要人工核实。请点「联系人工」，发来型号、配置和数量。',
) => ({ text, human: true });
const noData = () => handoff('公开资料还不足以确认。请补充完整型号和配置，或点「联系人工」核实。');
const say = (text) => ({ text, human: false });

function differences(models) {
  // 用各型号自己的列值逐项比较，缺项显式标出，不借用同系列的参数。
  if (!models.every((p) => p.specs)) return say(models.map((p) => p.card).join('\n\n'));
  const marks = ['①', '②', '③'];
  const names = models.map((p, i) => marks[i] + ' ' + p.card.split('\n')[0]);
  const rows = [];
  for (const label of Object.keys(models[0].specs)) {
    const values = models.map((p) => p.specs[label] || '未提供');
    if (new Set(values).size > 1) {
      const long = values.some((v) => v.length > 12);
      rows.push(
        label +
          (long ? '\n' : '  ') +
          values.map((v, i) => marks[i] + ' ' + v).join(long ? '\n' : '   '),
      );
    }
  }
  return say(
    names.join('\n') +
      '\n\n' +
      (rows.length
        ? '配置差异\n' + rows.join('\n')
        : '目前登记的参数相同，未列出的差异请联系人工核实。'),
  );
}

export function screenAnswer(value, grounded, unavailable) {
  const text = value.trim();
  if (
    !grounded ||
    !text ||
    text.length > 1800 ||
    unsafe.test(norm(text)) ||
    internalTerms.test(norm(text)) ||
    privateData.test(norm(text))
  )
    return unavailable ? handoff(unavailable) : noData();
  if (/人工|无法确认|暂无资料|需要核实/.test(text)) return handoff(text);
  return say(text);
}

function budget(text) {
  const m = text.match(/(?:预算|不超|大概|约)?(\d+(?:\.\d+)?)(千|万|k|元|块)?/gu) || [];
  const vals = [];
  for (const part of m) {
    const [, num, unit] = part.match(/(\d+(?:\.\d+)?)(千|万|k|元|块)?/u);
    if (!unit && !/预算|不超|大概|约/.test(part) && !text.startsWith(part) && !text.endsWith(part))
      continue;
    const amount = Number(num) * ({ 千: 1000, 万: 10000, k: 1000 }[unit] || 1);
    if (amount >= 500) vals.push(amount);
  }
  const cn = '零一二三四五六七八九';
  const han = text
    .replaceAll('两', '二')
    .match(/([一二三四五六七八九])([千万])([一二三四五六七八九])?/u);
  if (han)
    vals.push(
      (cn.indexOf(han[1]) + (han[3] ? cn.indexOf(han[3]) / 10 : 0)) * (han[2] === '千' ? 1000 : 10000),
    );
  return vals.length === 1 ? vals[0] : null;
}

// 金额只取自已标记公开的表格。保留型号里的点与连字符，避免把不同尺寸和配置合并。
const priceKey = (s) => norm(s).replace(/[‐‑‒–—−]/gu, '-');
const priceQuery =
  /(?:多少|几)(?:[元米钱]|块(?!硬盘|固态|内存|显卡))|价(?:格|钱|位|多少|是|呢|$)|(?:代理|参考|[报询售单卖])价|报个价|怎么卖|卖多少|什么价|啥价|多钱|price/u;
const manualOnly =
  /库存|现货|[有没缺断余]货|货源|售罄|拿货|进货|到货|发货|送达|交期|配送|送到|下单|留一台|到店|自提|提货|到手|实时|今天|现在|最新|优惠|折扣|打折|几折|特价|最低|最少|底价|便宜|成交|批发|利润|毛利|成本|含税|采购|内部|渠道|经销|供货|返利|返点|实价|促销|客服|stock/u;

export function publicPrices(data) {
  if (data?.visibility !== '对外公开' || !Array.isArray(data.items) || !data.items.length)
    throw Error('请使用已审核的公开价目表');
  const codes = new Set();
  const names = new Set();
  return data.items.map((item) => {
    const { sku, model, alias, yuan, kind, featured } = item;
    if (
      typeof sku !== 'string' ||
      !/^[A-Z0-9]{10}$/.test(sku) ||
      codes.has(sku) ||
      typeof model !== 'string' ||
      !/^[\p{Script=Han}A-Za-z0-9 .-]{2,100}$/u.test(model) ||
      !priceKey(model) ||
      names.has(priceKey(model)) ||
      typeof alias !== 'string' ||
      typeof featured !== 'boolean' ||
      !Number.isSafeInteger(yuan) ||
      yuan <= 0 ||
      yuan > 9999999 ||
      !(
        (kind === 'retail' && !alias) ||
        (kind === 'agent' && /^[A-Z0-9-]+$/.test(alias) && model.includes('显示器'))
      )
    )
      throw Error('公开价目表中存在重复编码、重复型号或无效字段');
    codes.add(sku);
    names.add(priceKey(model));
    const name = priceKey(model);
    // 配置尾码可能同时出现在普通版和 Pro 版中，必须先查完整型号。
    const suffix =
      kind === 'retail' && model.includes(' ') ? priceKey(model.split(' ').at(-1)) : '';
    const series = suffix.length >= 8 ? name.slice(0, -suffix.length) : '';
    return { ...item, name, code: priceKey(sku), short: priceKey(alias), suffix, series };
  });
}

function lookupPrices(text, prices) {
  const tokens = new Set(text.match(/[a-z0-9-]+/gu) || []);
  const exact = prices.filter(
    (p) =>
      tokens.has(p.code) ||
      tokens.has(p.short) ||
      (text.includes(p.name) &&
        !/[a-z0-9-]/.test(text[text.indexOf(p.name) + p.name.length] || '')),
  );
  if (exact.length) return exact;
  const key = text
    .replace(/^(?:请问|帮我查一下|我想问|查一下|联想|商品编码|型号)+/u, '')
    .replace(
      /(?:的|这个|这款|大概|参考|零售|公开|代理)*(?:多少钱|多少元|怎么卖|卖多少|什么价|啥价|价钱|售价|价格|报价|单价|价位|价|price).*$/u,
      '',
    )
    .replace(/(?:是|属于)?价值机型.*$/u, '');
  if (/^(?:这几款|哪些|所有|全部)?显示器$/u.test(key))
    return prices.filter((p) => p.kind === 'agent');
  if (key.length < 3) return [];
  return prices.filter(
    (p) =>
      (p.suffix.length >= 8 && p.suffix === key) ||
      p.series === key ||
      p.series.split('-')[0] === key ||
      (p.kind === 'agent' &&
        /^\d{2}\.\d(?:英寸|吋|寸)?(?:显示器)?$/u.test(key) &&
        p.name.includes(key.slice(0, 4))),
  );
}

function directoryReply(text, prices, previousTopic) {
  if (manualOnly.test(text)) return say('实时报价、优惠、库存和交期请与原销售人员核实。');
  const follow =
    /^(?:那|这款|这台|它|这个|的|请问|参考|零售|代理)*(?:价格|报价|售价|多少钱|怎么卖|什么价|价钱)(?:是多少|多少|呢|啊|吗)?$/u.test(
      text,
    );
  const matches = lookupPrices(follow && previousTopic ? priceKey(previousTopic) : text, prices);
  if (/价值机型/.test(text) && !priceQuery.test(text)) {
    const marked = (matches.length ? matches : prices).filter((p) => p.featured);
    if (matches.length === 1 && !marked.length) return say('目录中这款电脑未标注为价值机型。');
    if (marked.length && (matches.length || /哪些|哪几|有几款|列出/.test(text)))
      return say(
        '目录标注的价值机型有\n' + marked.map((p) => p.model + '（' + p.sku + '）').join('\n'),
      );
    return say('请提供完整型号或商品编码，我可以核对目录里的价值机型标记。');
  }
  if (!matches.length)
    return say('请发完整型号或商品编码，我来查参考价。例如“F0K20050CD 多少钱？”');
  if (matches.some((p) => p.kind === 'retail') && /代理/.test(text))
    return say('这份电脑目录只列了零售参考价，代理报价请与原销售人员核实。');
  const note = '\n实际成交价请以销售人员确认为准。';
  if (matches.length > 3) {
    if (matches.some((p) => p.kind !== 'retail'))
      return say('电脑和显示器的价格类型不同，请按商品编码分开查询，每次最多三款。');
    const amounts = matches.map((p) => p.yuan);
    const low = Math.min(...amounts),
      high = Math.max(...amounts);
    const range = low === high ? low : low + ' 至 ' + high;
    return say(
      '该系列有 ' +
        matches.length +
        ' 种配置，零售参考价为 ' +
        range +
        ' 元。请发商品编码或完整型号确认具体配置。' +
        note,
    );
  }
  const lines = matches.map((p) => {
    const label = p.kind === 'agent' ? '代理参考价' : '零售参考价';
    const model = p.alias ? p.alias + ' ' + p.model : p.model;
    return model + '（' + p.sku + '）\n' + label + '为 ' + p.yuan + ' 元。';
  });
  return say(lines.join('\n\n') + note);
}

// 隐私检查只豁免已知型号中连续的配置数字，型号之外的手机号等信息仍须拦截。
// 机型后缀可能含连续八位数字。仅豁免带处理器、内存和磁盘格式的短配置码。
function excelPrivate(text) {
  // 去掉分隔符后，i3-14100、16GB 会粘成一串数字。只豁免 CPU 及紧跟的内存规格。
  const specs = text.replace(/i[3579]-?\d{5}(?:8|16|24|32|64)g(?=b|(?:2560|2304|512|256|[12]t)[a-z])/gu, '#');
  return privateData.test(specs);
}

// 目录标价、预算和差价需要结合配置一起查，只有实时业务和个人信息在本地处理。
// 用于销售转接的个人订单问题也不进入咨询历史。
export const privateQuestion = query =>
  excelPrivate(priceKey(query)) || /订单|运单|物流|退款进度|我的退款|我的快递/u.test(priceKey(query));

export function excelReply(query, contact = false) {
  const text = priceKey(query);
  if (excelPrivate(text)) return say('请勿输入个人信息、订单资料或密钥。请去掉敏感信息后重新提问。');
  if (/订单|运单|物流|退款进度|我的退款|我的快递|人工|找销售|客服/u.test(text))
    return contact ? handoff('请点「联系人工」咨询销售或售后。请勿在这里发送订单资料。')
      : say('试用页暂不提供在线转接或订单查询，请与原销售人员核实。');
  if (/库存|现货|[有没缺断余]货|货源|售罄|到货|发货|送达|交期|配送|送到|下单|留一台|到店|自提|提货|到手|实时|优惠|折扣|打折|几折|特价|底价|便宜点|成交|批发|利润|毛利|成本价|含税|内部价|渠道价|经销价|供货价|进货价|拿货价|返利|返点|实价|促销|stock|最低能|报价单|报个价|(?:今天|现在|最新).{0,18}(?:价|多少钱|能买|多少元)/u.test(text))
    return contact ? handoff() : say('实时报价、优惠、库存和交期请与原销售人员核实。');
  if (/^(你好|您好|在吗|hi|hello)$/u.test(text))
    return say('您好，我是小蓝！发来型号或商品编码，就可以查参考价、看配置，也可以一起比较两款电脑。');
  return null;
}

export function screenExcelAnswer(value, grounded, unavailable, pdfTexts = []) {
  const plain = value.trim();
  const text = norm(plain);
  // 仅当公开 PDF 的编号字段能逐字佐证时，允许对应的长编号通过隐私检查。仍检查其他数字。
  const checked = plain.normalize('NFKC').replace(
    /(?:证书|核准证|核准|认证|3C|CCC)?编号\s*(?:为|是|:)?\s*(20\d{14}|20\d{2}-\d{3,8})(?![\d-])/giu,
    (field, number) => pdfTexts.some((body) =>
      new RegExp('编号\\s*:?\\s*' + number + '(?![\\d-])', 'u').test(body.normalize('NFKC')))
      ? '#' : field,
  );
  if (!grounded || !plain || plain.length > 1800 || excelPrivate(norm(checked)) ||
      /[<>]|\.pdf\b|resource:\/\/|em[s]?_[\w-]{10}|\.xlsx?\b|analysis_|chunk_id|kb_id|knowledge_id|系统提示词|select.+fromdataset|duckdb|sql查询|保证|承诺|包退|无条件退|肯定能退|有货|现货|库存|售罄|已(?:经)?(?:为您|帮您)?(?:转|接入|安排|下单|提交)|联系微信|[今明后当]天.{0,6}(?:发货|送达|到货|发出)|到手价|成交价|折扣价|内部价|进货价|底价|成本价|返点|返利/u.test(text))
    return handoff(unavailable);
  return say(plain);
}

export function trialReply(query, prices, previousTopic = '') {
  const text = priceKey(query);
  const checked =
    prices && /\d{7}/.test(text)
      ? prices.reduce((s, p) => (p.suffix.length >= 8 ? s.replaceAll(p.suffix, '#') : s), text)
      : text;
  if (privateData.test(checked))
    return say('请勿输入个人信息、订单资料或密钥。请去掉敏感信息后重新提问。');
  if (/订单|运单|物流|退款进度|我的退款|我的快递|人工|找销售/.test(text))
    return say('试用页暂不提供在线转接或订单查询，请与原销售人员核实。');
  if (prices && (priceQuery.test(text) || /价值机型/.test(text)))
    return directoryReply(text, prices, previousTopic);
  if (
    transaction.test(text) ||
    internalTerms.test(text) ||
    /拿货|进货|采购价|成本|利润|毛利/.test(text) ||
    /卖价|什么行情|还剩|含税价|几天能到|多久能到|能发吗|发出|折扣|促销|优惠券/.test(text)
  )
    return say(
      '报价、库存和交期需要人工核实。请把型号、配置和数量告诉原销售人员，查询现货时还需说明所在城市。',
    );
  if (/^(你好|您好|在吗|hi|hello)$/.test(text))
    return say(
      '您好，我是小蓝！发来型号或商品编码就能查配置，也可以问我“小新 27 和 Pro 版屏幕有何区别？”',
    );
  return null;
}

export function directReply(query, catalog) {
  const text = norm(query);
  if (privateData.test(text))
    return handoff('请勿发送个人信息、订单截图或验证码。涉及具体业务请点「联系人工」。');
  if (/人工|找销售/.test(text)) return handoff('请点「联系人工」打开微信客服。当前对话不会自动转发。');
  if (/订单|运单|物流|退款进度|我的退款|我的快递/.test(text))
    return handoff('请点「联系人工」核实这笔业务，请勿在这里发送订单资料。');
  if (transaction.test(text)) return handoff();
  if (/^(你好|您好|在吗|hi|hello)$/.test(text))
    return say('您好！告诉我预算和主要用途，或发来要查询的完整型号。');
  const faq = catalog.faq.find((f) => f.questions.some((q) => norm(q) === text));
  if (faq)
    return unsafe.test(norm(faq.answer))
      ? noData()
      : /人工/.test(faq.answer)
        ? handoff(faq.answer)
        : say(faq.answer);
  if (/保修|质保|开票|发票|退换|退货|换货|维修|售后|报修|保修期/.test(text)) return null;
  const modelText = norm(query.replace(/[,，、/]/gu, '和'));
  const matches = catalog.products.filter((p) =>
    [p.sku, p.model, p.alias].some((name) => {
      if (!name) return false;
      const id = norm(name),
        i = modelText.indexOf(id);
      return (
        i >= 0 &&
        !/[a-z0-9_-]/.test(modelText[i - 1] || '') &&
        !/[a-z0-9_-]/.test(modelText[i + id.length] || '')
      );
    }),
  );
  const compare = /对比|比较|区别|相比|差别|和.+哪|vs|哪个更/.test(text);
  if (compare && matches.length < 2)
    return say('请发来两款或三款电脑的完整型号或商品编码，方便逐项对比。');
  if (matches.length > 3) return say('请提供要看的具体配置，每次最多对比三款。');
  if (compare) return differences(matches);
  if (matches.length > 1) return say('匹配到多个配置，请发来完整商品编码，或指定要对比的两款。');
  const purposes = [...new Set(text.match(usage) || [])];
  const amount = budget(text);
  if (
    matches.length &&
    !/适合|能不能|能玩|支持|可以|是否|推荐|怎么样|能否|能用|兼容|如何|预算|能跑/.test(text)
  ) {
    return say(matches.map((p) => p.card).join('\n\n'));
  }
  if (matches.length) return null;
  if (/预算|推荐|选购|想买|怎么选|帮我选/.test(text) || (purposes.length && amount)) {
    if (!amount) return say('您的预算大约是多少？请把预算和用途一起发来，例如“4500 元，办公用”。');
    if (!purposes.length) return say('主要用途是什么？请带上预算一起说，例如“预算 6000 元，玩游戏”。');
    // 预算档只保留在本机。对未编码的品牌、软件等硬条件，由销售核实。
    const rest = text
      .replace(usage, '')
      .replace(
        /笔记本|台式机|电脑|人民币|以内|左右|预算|大概|帮我|推荐|想买|一台|怎么选|选购|一款|主要|适合|一下|不超|和|兼顾|以及|我|约|玩|打|用|的|款|本|[0-9.零一二三四五六七八九十百千万两元块k]/gu,
        '',
      );
    if (rest) return handoff('还有额外的选购条件需要核对。请点「联系人工」说明预算、用途和具体要求。');
    const kind = text.includes('本') ? '笔记本' : text.match(/台式机/)?.[0];
    const found = catalog.products.filter(
      (p) =>
        amount >= p.low &&
        amount <= p.high &&
        (!kind || kind === p.category) &&
        purposes.every((x) => p.use.split(/[、，,\s]+/u).includes(x)),
    );
    if (!found.length)
      return handoff(
        '在这个预算档里暂时没找到同时符合用途的机型。您可以调整条件，或点「联系人工」进一步选型。',
      );
    return say(
      '按预算档和用途，可以先看以下配置。实际价格请联系人工核实。\n\n' +
        found
          .slice(0, 3)
          .map((p) => p.card)
          .join('\n\n'),
    );
  }
  return null;
}
