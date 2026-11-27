// design-in-code's React add-on: a Babel plugin that tags every element with the file
// and line that made it, as data-dic="src/app/index.tsx:58:11", so the canvas can map
// what you select back to your code.
//
// Web elements (<div>) get a data-dic attribute. React Native components (<View>) get
// dataSet={{ dic }}, which React Native Web draws as the same attribute.
//
// Add it in development only; see the README. Options:
//   root          the project folder paths are written from (default: Babel's cwd)
//   reactNative   true / false to force how components are tagged (default: per file,
//                 true when the file imports react-native)

const path = require('node:path');

module.exports = function designInCode({ types: t }, options = {}) {
  const isOwnCode = filename => filename && !filename.includes(`${path.sep}node_modules${path.sep}`);

  return {
    name: 'design-in-code',
    visitor: {
      Program(program, state) {
        const filename = state.file.opts.filename;
        state.dicSkip = !isOwnCode(filename);
        if (state.dicSkip) return;
        const root = options.root || state.file.opts.root || state.cwd || process.cwd();
        state.dicFile = path.relative(root, filename).split(path.sep).join('/');
        state.dicNative =
          options.reactNative != null
            ? options.reactNative
            : program.node.body.some(
                n => n.type === 'ImportDeclaration' && /^react-native(-web)?$/.test(n.source.value),
              );
      },

      JSXOpeningElement(element, state) {
        if (state.dicSkip || !element.node.loc) return;
        const name = element.node.name;
        const { line, column } = element.node.loc.start;
        const where = `${state.dicFile}:${line}:${column + 1}`;
        const has = attr =>
          element.node.attributes.some(a => a.type === 'JSXAttribute' && a.name.name === attr);

        // <div>, <span>: a plain attribute
        if (name.type === 'JSXIdentifier' && /^[a-z]/.test(name.name)) {
          if (has('data-dic')) return;
          element.node.attributes.push(t.jsxAttribute(t.jsxIdentifier('data-dic'), t.stringLiteral(where)));
          return;
        }
        if (!state.dicNative) return;
        // <View>, <Animated.View>: React Native Web's dataSet. Other namespaced
        // components (<Stack.Screen>) are configuration, not elements: left alone.
        const isComponent =
          (name.type === 'JSXIdentifier' && /^[A-Z]/.test(name.name)) ||
          (name.type === 'JSXMemberExpression' && name.object.type === 'JSXIdentifier' && name.object.name === 'Animated');
        if (!isComponent || has('dataSet')) return;
        element.node.attributes.push(
          t.jsxAttribute(
            t.jsxIdentifier('dataSet'),
            t.jsxExpressionContainer(t.objectExpression([t.objectProperty(t.identifier('dic'), t.stringLiteral(where))])),
          ),
        );
      },
    },
  };
};
