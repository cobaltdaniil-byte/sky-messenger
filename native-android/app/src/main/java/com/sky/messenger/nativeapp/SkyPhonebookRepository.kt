package com.sky.messenger.nativeapp

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.ContactsContract
import com.google.i18n.phonenumbers.PhoneNumberUtil
import java.util.Locale

data class SkyPhonebookContact(
    val contactId: Long,
    val displayName: String,
    val phoneNumbers: List<String>,
)

/**
 * Reads names and phone numbers from the device address book.
 *
 * Data remains on this device. This repository has no network client and never
 * uploads, hashes, or persists the user's address book.
 */
class SkyPhonebookRepository(context: Context) {
    private val appContext = context.applicationContext

    fun hasReadPermission(): Boolean =
        appContext.checkSelfPermission(Manifest.permission.READ_CONTACTS) ==
            PackageManager.PERMISSION_GRANTED

    /**
     * Converts a phonebook entry to canonical E.164 using the device's locale
     * for national-format numbers. Invalid/incomplete entries are not uploaded.
     */
    fun normalizePhoneNumber(raw: String): String? {
        val region = Locale.getDefault().country
            .takeIf { it.matches(Regex("^[A-Za-z]{2}$")) }
            ?.uppercase(Locale.ROOT)
            ?: "US"
        return try {
            val parsed = PhoneNumberUtil.getInstance().parse(raw, region)
            if (!PhoneNumberUtil.getInstance().isValidNumber(parsed)) {
                null
            } else {
                PhoneNumberUtil.getInstance().format(
                    parsed,
                    PhoneNumberUtil.PhoneNumberFormat.E164,
                )
            }
        } catch (_: Exception) {
            null
        }
    }

    fun readContacts(): List<SkyPhonebookContact> {
        check(hasReadPermission()) { "phonebook_permission_required" }

        val projection = arrayOf(
            ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER,
            ContactsContract.CommonDataKinds.Phone.NORMALIZED_NUMBER,
        )
        val grouped = LinkedHashMap<Long, MutablePhonebookEntry>()

        appContext.contentResolver.query(
            ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
            projection,
            null,
            null,
            "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} COLLATE LOCALIZED ASC",
        )?.use { cursor ->
            val idColumn = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.CONTACT_ID)
            val nameColumn = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME)
            val numberColumn = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.NUMBER)
            val normalizedColumn = cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.NORMALIZED_NUMBER)

            while (cursor.moveToNext()) {
                val number = cursor.getString(numberColumn)?.trim().orEmpty()
                if (number.isBlank()) continue

                val contactId = cursor.getLong(idColumn)
                val displayName = cursor.getString(nameColumn)
                    ?.trim()
                    ?.ifBlank { null }
                    ?: "Без имени"
                val normalized = cursor.getString(normalizedColumn)
                    ?.trim()
                    ?.takeIf { it.isNotBlank() }
                    ?: number.filterNot(Char::isWhitespace)

                val entry = grouped.getOrPut(contactId) {
                    MutablePhonebookEntry(contactId, displayName)
                }
                entry.numbers.putIfAbsent(normalized, number)
            }
        } ?: return emptyList()

        return grouped.values.map { entry ->
            SkyPhonebookContact(
                contactId = entry.contactId,
                displayName = entry.displayName,
                phoneNumbers = entry.numbers.values.toList(),
            )
        }
    }

    private data class MutablePhonebookEntry(
        val contactId: Long,
        val displayName: String,
        val numbers: LinkedHashMap<String, String> = LinkedHashMap(),
    )
}
