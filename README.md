# Savings Wallet 1.0.27

**Unsigned direct downloads.** These developer packages are independent of store review. Verify the SHA-256 sums before loading them. Use an empty browser profile. Never enter a recovery phrase for a connection test.

Chrome and Brave support developer mode and Load unpacked on the extracted folder. In Firefox 140 or later, open about:debugging, select This Firefox and use Load Temporary Add-on with the Firefox ZIP. Firefox removes temporary add-ons on restart.

## Reproduce the browser packages

Start in an empty directory. Extract the source ZIP there, including the hidden `.npmrc` file. The build expects the files in this directory, including `package-lock.json`. Use Ubuntu 24.04 on Linux ARM64 and [Node.js 24.14.0](https://nodejs.org/dist/v24.14.0/) with its bundled npm 11.9.0. The official Linux ARM64 archive is [here](https://nodejs.org/dist/v24.14.0/node-v24.14.0-linux-arm64.tar.gz). Extract the runtime outside the source tree and put its bin directory first on PATH.

```sh
node --version
npm --version
npm ci
npm run build:popup
node scripts/build-ext.mjs
sha256sum public/swig-lping-wallet-{firefox-mv3,chrome-brave-mv3,source}.zip
```

Installation needs the public npm registry, including the platform-specific optional binaries. The lockfile fixes the dependency versions. The included npm configuration disables lifecycle scripts. No account, signing material, system zip utility, make, or deployment tools are required. Avoid adding files to the source directory during the build.

Compare the extracted unsigned submission with `dist-ext-firefox/` or `dist-ext-chrome/`, including all files. The corresponding ZIPs are in `public/`. The build script uses fixed timestamps and sorted paths. Pin the Node release to avoid ZIP and PNG compression differences. Store-added signatures change the distributed file.

## Review without a wallet

Start `node scripts/review-page.mjs` and visit the loopback URL it prints. Choose **Check connection**, compare the requesting origin and choose **Dismiss request**. The page should show **Request declined**. No payment or credentials are required.

## Privacy and permissions

The extension shares a public address after connection. RPC providers and wallet services can receive addresses, transaction previews and requested network operations. Optional website lookups start off. Enabling them can send addresses or cashtags found on supported pages to RPC or market-data services. Review destinations and fees before approving any request.

## Third-party software

Read [the notices](THIRD-PARTY-NOTICES.txt) for the bundled components and license texts. This source includes the browser library rpc-websockets 9.3.9 under LGPLv3, from [its published revision](https://github.com/elpheria/rpc-websockets/tree/af8980776b55c2320b790556f775266fd5afc3ce). The browser inputs match the package source map. The library may be modified and relinked, including reverse engineering to debug those changes.

To rebuild with a modified library, first run `npm ci` here. Copy `third-party/rpc-websockets` outside this directory. Edit its browser sources, then from the wallet root run the following with that copy's path. Keep the library interface compatible. Modified outputs have different checksums.

```sh
LIB=/path/to/rpc-websockets
node_modules/.bin/esbuild "$LIB/src/index.browser.ts" --bundle --platform=browser --packages=external --format=esm --outfile=node_modules/rpc-websockets/dist/index.browser.mjs
node_modules/.bin/esbuild "$LIB/src/index.browser.ts" --bundle --platform=browser --packages=external --format=cjs --outfile=node_modules/rpc-websockets/dist/index.browser.cjs
npm run build
```
