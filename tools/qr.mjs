import { appLink } from '../server/feishu.mjs'

const appId = process.argv[2] || process.env.FEISHU_APP_ID
if (!/^cli_[a-zA-Z0-9]+$/.test(appId)) {
  console.error('用法：npm run qr -- cli_你的应用ID，也可在 .env 中填写 FEISHU_APP_ID')
  process.exit(1)
}
const link = appLink(appId)
console.log(link)
console.log('生成可打印二维码：')
console.log(`npx --yes --package=qrcode qrcode -o cabinet-qr.png -w 640 "${link}"`)

