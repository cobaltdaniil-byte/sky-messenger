#pragma once

#include "CoreMinimal.h"
#include "Engine/GameInstance.h"
#include "AEGameInstance.generated.h"

/**
 * First multiplayer slice: one player hosts a listen server and the second
 * connects directly using an IP address or DNS name. EOS invitations and
 * NAT traversal are intentionally a later milestone.
 */
UCLASS()
class AUTOEMPIRE_API UAEGameInstance : public UGameInstance
{
    GENERATED_BODY()

public:
    UFUNCTION(BlueprintCallable, Category = "Auto Empire|Multiplayer")
    bool HostGame();

    UFUNCTION(BlueprintCallable, Category = "Auto Empire|Multiplayer")
    bool JoinGameByAddress(const FString& Address);

    UFUNCTION(BlueprintPure, Category = "Auto Empire|Multiplayer")
    const FString& GetLastNetworkError() const { return LastNetworkError; }

    UPROPERTY(EditDefaultsOnly, BlueprintReadOnly, Category = "Auto Empire|Multiplayer")
    FString HostMapPath = TEXT("/Game/AutoEmpire/Maps/MP_TestCity");

    UPROPERTY(EditDefaultsOnly, BlueprintReadOnly, Category = "Auto Empire|Multiplayer")
    int32 DefaultGamePort = 7777;

private:
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "Auto Empire|Multiplayer", meta = (AllowPrivateAccess = "true"))
    FString LastNetworkError;
};
