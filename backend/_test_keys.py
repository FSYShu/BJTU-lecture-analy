from app.config import settings

print("api_key:", repr(settings.siliconflow_api_key))
print("api_keys:", repr(settings.siliconflow_api_keys))
print("api_keys_list:", repr(settings.api_keys_list))

settings.siliconflow_api_key = ""
print("after set empty:")

print("api_key:", repr(settings.siliconflow_api_key))
print("api_keys_list:", repr(settings.api_keys_list))