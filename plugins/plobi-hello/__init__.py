"""P1 试点插件 `plobi-hello` 的入口模块。

它**一个 hook 都不挂**：这枚插件唯一的作用是在工作区多一枚页签，界面完全由
`ui/index.html` 提供（`plobi-plugin://plobi-hello/index.html`）。

那为什么还留着这个文件？插件加载器是按目录加载模块的（`_load_directory_module`
在 `__init__.py` 不存在时抛 `FileNotFoundError`），少了它，插件在「启用」那一刻
就会加载失败——虽然界面那条路并不依赖 Python 侧。留一个空的入口模块，
「只声明界面、不要后端」就是一份干净的合法形态。
"""

from __future__ import annotations
