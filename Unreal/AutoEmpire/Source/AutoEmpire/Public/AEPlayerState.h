#pragma once

#include "CoreMinimal.h"
#include "GameFramework/PlayerState.h"
#include "AEPlayerState.generated.h"

/**
 * Replicated player data. Economic changes are server-authoritative:
 * clients can read Cash but only the server may apply a transaction.
 */
UCLASS()
class AUTOEMPIRE_API AAEPlayerState : public APlayerState
{
    GENERATED_BODY()

public:
    AAEPlayerState();

    UFUNCTION(BlueprintPure, Category = "Auto Empire|Economy")
    int64 GetCash() const { return Cash; }

    UFUNCTION(BlueprintCallable, BlueprintAuthorityOnly, Category = "Auto Empire|Economy")
    bool ApplyCashDelta(int64 Delta);

protected:
    UPROPERTY(ReplicatedUsing = OnRep_Cash, VisibleAnywhere, BlueprintReadOnly, Category = "Auto Empire|Economy")
    int64 Cash = 100000;

    UFUNCTION()
    void OnRep_Cash();

    virtual void GetLifetimeReplicatedProps(TArray<FLifetimeProperty>& OutLifetimeProps) const override;
};
