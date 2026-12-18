# Programs behind the reports on `reference/project-file.mdx`

## essence.json:3:3 `unknown-setting`

```jsonc
{
	"build": {
		"minifyy": true
	}
}
```

## essence.json:3:12 `setting-shape`

```jsonc
{
	"test": {
		"cases": "200"
	}
}
```

## essence.json:3:3 `moved-setting`

```jsonc
{
	"test": {
		"exclude": ["fixtures"]
	}
}
```

## essence.json:5:1 `unreadable-project-file`

```jsonc
{
	"test": {
		"skipTags": ["slow"],
		"cases": 200
}
```
