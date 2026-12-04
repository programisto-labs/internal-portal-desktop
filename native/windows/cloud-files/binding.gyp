{
  "targets": [
    {
      "target_name": "lasco_cloud_files",
      "sources": ["cloud_files.cc"],
      "defines": ["NAPI_VERSION=8", "UNICODE", "_UNICODE", "NOMINMAX"],
      "libraries": ["cldapi.lib"],
      "msvs_settings": {
        "VCCLCompilerTool": { "ExceptionHandling": 1, "AdditionalOptions": ["/std:c++17"] }
      }
    }
  ]
}
