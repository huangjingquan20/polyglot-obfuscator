"""Project syntax checks and optional local extension build. Never imports input."""
import ast
import json
from pathlib import Path
import symtable
import sys
import tempfile
import tokenize


def bindings(table):
    names = tuple(sorted((s.get_name(), s.is_local(), s.is_global(),
                          s.is_nonlocal(), s.is_free(), s.is_parameter(),
                          s.is_imported()) for s in table.get_symbols()))
    return (table.get_type(), table.get_name(), names,
            tuple(bindings(child) for child in table.get_children()))


def checked_source(path):
    with tokenize.open(path) as stream:
        source = stream.read()
    tree = ast.parse(source, str(path))
    compile(tree, str(path), 'exec')
    scope = bindings(symtable.symtable(source, str(path), 'exec'))
    # Keep all public and lexical bindings. Reject any structural drift.
    candidate = ast.unparse(tree)
    if ast.dump(tree) != ast.dump(ast.parse(candidate)):
        raise ValueError(f'{path}: AST changed during normalization')
    if scope != bindings(symtable.symtable(candidate, str(path), 'exec')):
        raise ValueError(f'{path}: symbol bindings changed')
    header = source.split('\n', 1)[0] + '\n' if source.startswith('#!') else ''
    return header + candidate + '\n'


def native(path, dest, name):
    from Cython.Build import cythonize
    from setuptools import Distribution, Extension
    if not all(part.isidentifier() for part in name.split('.')) or path.name == '__init__.py':
        raise ValueError('Expected an importable non-initializer module')
    with tempfile.TemporaryDirectory() as tmp:
        staged = Path(tmp, path.name)
        staged.write_bytes(path.read_bytes())
        extensions = cythonize([Extension(name, [str(staged)])],
                               compiler_directives={'language_level': 3, 'annotation_typing': False})
        dist = Distribution({'ext_modules': extensions})
        cmd = dist.get_command_obj('build_ext')
        cmd.build_lib = str(dest)
        cmd.build_temp = str(Path(tmp, 'obj'))
        dist.run_command('build_ext')
        if not Path(cmd.get_ext_fullpath(name)).is_file():
            raise RuntimeError('Missing extension output')


if __name__ == '__main__':
    path = Path(sys.argv[1])
    source = checked_source(path)
    if len(sys.argv) == 2:
        print(json.dumps(source))
    else:
        native(path, Path(sys.argv[2]), sys.argv[3])

