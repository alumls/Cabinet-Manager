import { publicOrigin } from '../server/public-url.mjs'

let link
try {
  link = publicOrigin(process.argv[2] || process.env.PUBLIC_BASE_URL) + '/'
} catch (error) {
  console.error(error.message)
  console.error('请填写 .env 中的 PUBLIC_BASE_URL，或通过 npm run qr -- 传入完整的 HTTPS 地址')
  process.exit(1)
}
console.log(link)
console.log('生成可打印二维码：')
console.log(`npx --yes --package=qrcode qrcode -o cabinet-qr.png -w 640 "${link}"`)

