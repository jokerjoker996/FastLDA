这是一个可直接编译的生成式设计树：

```json
{
  "schema": "fastlda.design-tree-gen/v1",
  "name": "训练用机身",
  "roots": [
    {
      "ref": "body",
      "type": "body",
      "geometry": { "templateId": "fastlda.body" },
      "params": { "length": 600, "width": 200, "height": 100 },
      "children": []
    }
  ],
  "acceptance": [
    { "check": "component_count", "type": "body", "equals": 1 },
    { "check": "param_equals", "ref": "body", "param": "length", "equals": 600 }
  ]
}
```
