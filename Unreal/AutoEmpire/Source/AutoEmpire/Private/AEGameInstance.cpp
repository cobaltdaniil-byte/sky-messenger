#include "AEGameInstance.h"

#include "Engine/World.h"
#include "GameFramework/PlayerController.h"
#include "Kismet/GameplayStatics.h"

bool UAEGameInstance::HostGame()
{
    LastNetworkError.Reset();

    if (HostMapPath.IsEmpty())
    {
        LastNetworkError = TEXT("Не задана карта для запуска.");
        return false;
    }

    UGameplayStatics::OpenLevel(this, FName(*HostMapPath), true, TEXT("listen"));
    return true;
}

bool UAEGameInstance::JoinGameByAddress(const FString& Address)
{
    LastNetworkError.Reset();

    FString Target = Address.TrimStartAndEnd();
    if (Target.IsEmpty() ||
        Target.Contains(TEXT(" ")) ||
        Target.Contains(TEXT("://")) ||
        Target.Contains(TEXT("/")) ||
        Target.Contains(TEXT("\\")))
    {
        LastNetworkError = TEXT("Введите IP-адрес или доменное имя сервера без URL-схемы.");
        return false;
    }

    // IPv4 addresses and DNS names may omit the port; the game uses UDP 7777.
    if (!Target.Contains(TEXT(":")))
    {
        Target += FString::Printf(TEXT(":%d"), DefaultGamePort);
    }

    UWorld* World = GetWorld();
    APlayerController* PlayerController = World ? World->GetFirstPlayerController() : nullptr;
    if (!PlayerController)
    {
        LastNetworkError = TEXT("Не найден локальный контроллер игрока.");
        return false;
    }

    PlayerController->ClientTravel(Target, TRAVEL_Absolute);
    return true;
}
