// Conventional Commits 的机器闸。CONTRIBUTING.md 从写下那天起就要求它，
// 而仓库里实际符合率只有 12%（其余 84% 是 [WP-XXX] 工单前缀）——规范写了没人查，
// 等于没写。这道闸只约束之后的提交，不回改历史。
//
// 松三道，都是中文项目的实情：
//   subject-case          中文没有大小写，config-conventional 的 lower-case 规则只对英文生效，留着纯属噪音
//   subject-full-stop     中文习惯以「。」收尾，不按英文规矩去掉句点
//   *-max-line-length     body/footer 的 100 字符上限按字符数算，一段中文两三句就超，误伤远大于收益
module.exports = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'subject-case': [0],
    'subject-full-stop': [0],
    'body-max-line-length': [0],
    'footer-max-line-length': [0],
    'header-max-length': [2, 'always', 100]
  }
}
