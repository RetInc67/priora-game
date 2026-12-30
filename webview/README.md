# Подключение к Android WebView

В исходном проекте есть только веб-приложение. Этот каталог содержит необязательный адаптер для существующей оболочки Android. В Chrome достаточно веб-версии с поддержкой Vibration API.

1. Добавьте в манифест оболочки перед элементом `application` строку `<uses-permission android:name="android.permission.VIBRATE" />`.
2. Перенесите AndroidHaptics.kt в исходники приложения. Для компиляции нужен Android SDK 31 или новее.
3. Подключите мост перед загрузкой страницы игры в доверенном WebView, который открывает только собственные ресурсы. Не направляйте в него внешние страницы или iframe.

```kotlin
val haptics = com.priora.web.AndroidHaptics(applicationContext)
webView.settings.javaScriptEnabled = true
webView.settings.domStorageEnabled = true
webView.addJavascriptInterface(haptics, "AndroidHaptics")
```

Разместите содержимое dist в assets и отдавайте его через AndroidX WebViewAssetLoader с HTTPS. Для загрузки модулей, моделей и Draco нужен корректный MIME-тип JavaScript и WASM. При закрытии Activity вызовите `haptics.cancel()` и `webView.removeJavascriptInterface("AndroidHaptics")`.

Начиная с API 26 при наличии регулировки амплитуды адаптер меняет силу удара. В браузере меняются длительность импульсов и интервалы. Системные настройки и поддержка устройства могут отключать отдачу.

Для импорта GLB из меню передайте выбор файла из `WebChromeClient.onShowFileChooser` системному проводнику Android. Достаточно чтения выбранного URI. Выдавать приложению доступ ко всему накопителю не нужно. Если оболочка не реализует выбор файла, импорт доступен в Chrome для Android.
