// HBuilderX has already compiled the mini-program. The extra WeChat ES6 pass
// can hoist a local variable over the vendor import in the signed-in request path.
export const wechatCompileSettings = {
  es6: false,
  minify: true,
  minifyJS: true,
  minifyWXML: true,
  minifyWXSS: true,
}
